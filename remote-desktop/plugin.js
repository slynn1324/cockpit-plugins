import RFB from './novnc.js';

/* The VNC server is always the local x11vnc; the target is deliberately not configurable. */
const HOST = '127.0.0.1';
const PORT = 5900;

/* Fixed picture settings: a little less JPEG quality and more compression than noVNC's
   defaults (6 / 2) means far fewer bytes through Cockpit's relay, which is what keeps it smooth. */
const QUALITY = 5;       // 0-9, JPEG quality
const COMPRESSION = 6;   // 0-9, zlib level

const $ = id => document.getElementById(id);
const screenEl = $('screen');

/* ---------- settings (per browser, best effort) ---------- */
const store = {
    get(k, d) { try { return localStorage.getItem('novnc-plugin-' + k) ?? d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('novnc-plugin-' + k, v); } catch (e) { /* ignore */ } },
};
$('opt-scale').checked = store.get('scale', '1') === '1';

/* ---------- WebSocket-like adapter around a Cockpit stream channel ---------- */
/* noVNC accepts any object with this shape in place of a URL. */
class CockpitSocket {
    constructor(channel) {
        this._ch = channel;
        this._queue = [];
        this._onmessage = null;
        this.binaryType = 'arraybuffer';
        this.protocol = '';
        this.readyState = 0;            // 0 connecting, 1 open, 2 closing, 3 closed
        this.onopen = null;
        this.onclose = null;
        this.onerror = null;
        this.problem = null;
        this._wasOpen = false;

        /* Resolves when the TCP connection is up, rejects if it never was. */
        this.opened = new Promise((resolve, reject) => {
            channel.addEventListener('ready', () => { this._wasOpen = true; this.readyState = 1; resolve(); });
            channel.addEventListener('close', (ev, options) => {
                this.problem = (options && options.problem) || 'closed';
                const wasOpen = this._wasOpen;   // also true when we closed it ourselves
                this.readyState = 3;
                if (!wasOpen)
                    reject(this);
                else if (this.onclose)
                    this.onclose({ code: 1006, reason: this.problem, wasClean: this.problem === 'closed' });
            });
        });
        this.opened.catch(() => { /* handled by the caller */ });

        /* Register now: the VNC server speaks first, so nothing may be lost
           between "ready" and noVNC attaching its handler. */
        channel.addEventListener('message', (ev, data) => {
            const buf = (typeof data === 'string')
                ? new TextEncoder().encode(data).buffer
                : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
            if (this._onmessage)
                this._onmessage({ data: buf });
            else
                this._queue.push(buf);
        });
    }

    get onmessage() { return this._onmessage; }
    set onmessage(fn) {
        this._onmessage = fn;
        /* Deliver anything that arrived early, but only after noVNC has
           finished attaching (it sets other handlers right after this). */
        if (fn && this._queue.length)
            setTimeout(() => {
                const q = this._queue;
                this._queue = [];
                q.forEach(b => this._onmessage && this._onmessage({ data: b }));
            }, 0);
    }

    send(data) {
        if (this.readyState === 1)
            this._ch.send(data.slice());  // copy: noVNC reuses its send buffer
    }

    close() {
        if (this.readyState < 2) {
            this.readyState = 2;
            this._ch.close();
        }
    }
}

/* ---------- UI helpers ---------- */
/* Status is shown in the screen area while not connected, and via the button label. */
function setMessage(text) {
    $('hint').textContent = text;
}

let noteTimer = null;
function note(text) {
    const el = $('note');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => el.classList.remove('show'), 4000);
}

function problemText(problem) {
    switch (problem) {
    case 'not-found':
        return 'The remote desktop service is not reachable. Is x11vnc running?';
    case 'access-denied':
    case 'not-authorized':
        return 'Access denied';
    case 'terminated':
    case 'closed':
        return 'Connection closed by the remote desktop service';
    default:
        return `Connection failed (${problem})`;
    }
}

function setButton(connected) {
    const b = $('btn-connect');
    b.textContent = connected ? 'Disconnect' : 'Connect';
    b.classList.toggle('primary', !connected);
}

function setConnectedUi(connected) {
    $('btn-cad').disabled = !connected;
    $('btn-paste').disabled = !connected;
    screenEl.classList.toggle('live', connected);
}

/* ---------- connection management with auto-reconnect ---------- */
let rfb = null;
let curSock = null;
let want = false;       // user wants a connection (retry on loss)
let session = 0;        // invalidates callbacks from older attempts
let retries = 0;
let connectedAt = 0;
let timer = null;

function retryLater(reason) {
    if (!want) {
        setMessage('Not connected. Click Connect to start.');
        setButton(false);
        return;
    }
    retries++;
    const secs = Math.min(retries, 10);
    setMessage(`${reason}. Retrying in ${secs}s…`);
    timer = setTimeout(connect, secs * 1000);
}

async function connect() {
    clearTimeout(timer);
    const mine = ++session;
    want = true;
    setButton(true);
    $('cred').classList.remove('show');
    setMessage('Connecting…');

    const channel = cockpit.channel({ payload: 'stream', address: HOST, port: PORT, binary: true });
    const sock = new CockpitSocket(channel);

    try {
        await sock.opened;
    } catch (failed) {
        if (mine !== session) return;
        retryLater(problemText(sock.problem));
        return;
    }
    if (mine !== session) { sock.close(); return; }

    curSock = sock;
    rfb = new RFB(screenEl, sock, { shared: false });
    const me = rfb;
    me.scaleViewport = $('opt-scale').checked;
    me.qualityLevel = QUALITY;
    me.compressionLevel = COMPRESSION;

    me.addEventListener('connect', () => {
        if (mine !== session) return;
        connectedAt = Date.now();
        setConnectedUi(true);
        me.focus();
    });

    me.addEventListener('credentialsrequired', () => {
        if (mine !== session) return;
        setMessage('VNC password required');
        $('cred').classList.add('show');
        $('cred-pw').value = '';
        $('cred-pw').focus();
    });

    me.addEventListener('securityfailure', ev => {
        if (mine === session)
            setMessage(`Authentication failed: ${ev.detail.reason || 'security failure'}`);
    });

    me.addEventListener('clipboard', async ev => {
        try { await navigator.clipboard.writeText(ev.detail.text); } catch (e) { /* needs focus/permission */ }
    });

    me.addEventListener('disconnect', ev => {
        setConnectedUi(false);
        if (rfb === me) rfb = null;
        if (mine !== session) return;
        $('cred').classList.remove('show');
        if (Date.now() - connectedAt > 15000) retries = 0;   // was stable: restart backoff
        retryLater(ev.detail.clean ? 'Disconnected' : 'Connection lost');
    });
}

function disconnect() {
    want = false;
    session++;
    clearTimeout(timer);
    if (rfb) { rfb.disconnect(); rfb = null; }
    setConnectedUi(false);
    $('cred').classList.remove('show');
    setMessage('Not connected. Click Connect to start.');
    setButton(false);
}

/* ---------- wiring ---------- */
$('btn-connect').addEventListener('click', () => (want ? disconnect() : connect()));

$('cred-ok').addEventListener('click', () => {
    if (rfb) rfb.sendCredentials({ password: $('cred-pw').value });
    $('cred').classList.remove('show');
});
$('cred-pw').addEventListener('keydown', ev => { if (ev.key === 'Enter') $('cred-ok').click(); });

$('opt-scale').addEventListener('change', ev => {
    store.set('scale', ev.target.checked ? '1' : '0');
    if (rfb) rfb.scaleViewport = ev.target.checked;
});

/* Full screen: the plugin lives in an iframe of the Cockpit shell (same origin), so we
   put that iframe element itself into the browser's full-screen mode. */
function fsElement() { return window.frameElement || document.documentElement; }
function inFullscreen() {
    const el = fsElement(), d = el.ownerDocument;
    return (d.fullscreenElement || d.webkitFullscreenElement) === el;
}
async function toggleFullscreen() {
    const el = fsElement(), d = el.ownerDocument;
    try {
        if (inFullscreen())
            await (d.exitFullscreen || d.webkitExitFullscreen).call(d);
        else
            await (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
    } catch (e) {
        note('Full screen is not available in this browser');
    }
    if (rfb) rfb.focus();
}
function updateFullscreenButton() {
    const on = inFullscreen();
    $('btn-fs').textContent = on ? 'Exit full screen' : 'Full screen';
    document.documentElement.classList.toggle('fullscreen', on);   // the browser's backdrop is black
}
$('btn-fs').addEventListener('click', toggleFullscreen);
for (const ev of ['fullscreenchange', 'webkitfullscreenchange'])
    fsElement().ownerDocument.addEventListener(ev, updateFullscreenButton);

$('btn-cad').addEventListener('click', () => { if (rfb) { rfb.sendCtrlAltDel(); rfb.focus(); } });
$('btn-paste').addEventListener('click', async () => {
    try {
        const text = await navigator.clipboard.readText();
        if (rfb && text) rfb.clipboardPasteFrom(text);
    } catch (e) {
        note('Clipboard access was denied by the browser');
    }
    if (rfb) rfb.focus();
});

/* Cockpit keeps a page alive (just hidden) when you navigate to another page, so an
   unload handler never fires. Drop the session whenever the page is hidden: the
   remote screen is simply shown again, as it is, the next time you connect. */
function pageHidden() {
    /* A display:none iframe keeps its old window size and document.hidden stays false,
       but its elements lose their layout boxes. */
    return cockpit.hidden === true || screenEl.getClientRects().length === 0;
}
function dropIfHidden() {
    if ((want || rfb) && pageHidden())
        disconnect();
}
if (typeof cockpit.addEventListener === 'function')
    cockpit.addEventListener('visibilitychange', dropIfHidden);
else
    cockpit.onvisibilitychange = dropIfHidden;
new IntersectionObserver(entries => { if (!entries[entries.length - 1].isIntersecting) dropIfHidden(); }).observe(screenEl);
setInterval(dropIfHidden, 1000);        // backstop for frames hidden without an event

/* Close the channel right away when the page goes away, so no stale client lingers. */
function hardClose() {
    want = false;
    session++;
    clearTimeout(timer);
    try { if (rfb) rfb.disconnect(); } catch (e) { /* ignore */ }
    try { if (curSock) curSock.close(); } catch (e) { /* ignore */ }
}
for (const ev of ['pagehide', 'beforeunload'])
    window.addEventListener(ev, hardClose);

/* The page always opens disconnected, so page load and the VNC stream don't compete. */
