(function () {
  var PATH = "/etc/samba/smb.conf";
  var UNIT = "smbd.service";
  var $ = function (id) { return document.getElementById(id); };

  var file = cockpit.file(PATH, { superuser: "require" });
  var tag = null;
  var original = "";

  function msg(id, kind, text) {
    var el = $(id);
    el.className = "alert" + (kind ? " " + kind : "");
    el.textContent = text || "";
  }

  /* ---------- Service status ---------- */
  function refreshStatus() {
    return cockpit.spawn(
      ["systemctl", "show", UNIT,
       "--property=LoadState,ActiveState,SubState,UnitFileState,MainPID,ActiveEnterTimestamp"],
      { err: "message" }
    ).then(function (out) {
      var p = {};
      out.split("\n").forEach(function (l) {
        var i = l.indexOf("=");
        if (i > 0) p[l.slice(0, i)] = l.slice(i + 1);
      });
      var cls = "label", text = p.ActiveState || "unknown";
      if (p.LoadState === "not-found") { cls += " warn"; text = "Not installed"; }
      else if (p.ActiveState === "active") { cls += " ok"; text = "Running"; }
      else if (p.ActiveState === "failed") { cls += " bad"; text = "Failed"; }
      else if (p.ActiveState === "inactive") { text = "Stopped"; }
      $("st-label").className = cls;
      $("st-label").textContent = text;
      $("st-sub").textContent = p.SubState || "–";
      $("st-enabled").textContent = p.UnitFileState || "–";
      $("st-pid").textContent = (p.MainPID && p.MainPID !== "0") ? p.MainPID : "–";
      $("st-since").textContent = p.ActiveEnterTimestamp || "–";
      checkStale(p.ActiveState === "active");
      if ($("svc-msg").classList.contains("bad") && $("svc-msg").dataset.kind === "status")
        msg("svc-msg", "", "");
    }, function (ex) {
      $("st-label").className = "label bad";
      $("st-label").textContent = "Error";
      msg("svc-msg", "bad", "Could not read service status: " + ex.message);
      $("svc-msg").dataset.kind = "status";
    });
  }

  /* Show the banner when smbd is running but smb.conf was modified after smbd started,
     i.e. the file on disk is not the configuration smbd is currently running. */
  async function checkStale(active) {
    var banner = $("restart-banner");
    if (!active) { banner.hidden = true; return; }
    var r = await run(["bash", "-c",
      'm=$(stat -c %Y "$1") || exit 1; ' +
      's=$(date -d "$(systemctl show "$2" --property=ActiveEnterTimestamp --value)" +%s) || exit 1; ' +
      'echo "$m $s"',
      "bash", PATH, UNIT], { err: "message" });
    if (!r.ok) { banner.hidden = true; return; }
    var t = r.out.trim().split(/\s+/);
    var fileSecs = parseInt(t[0], 10), startSecs = parseInt(t[1], 10);
    if (isNaN(fileSecs) || isNaN(startSecs) || fileSecs <= startSecs) {
      banner.hidden = true;
      return;
    }
    $("bn-file").textContent = new Date(fileSecs * 1000).toLocaleString();
    $("bn-start").textContent = new Date(startSecs * 1000).toLocaleString();
    banner.hidden = false;
  }

  function restart() {
    var btn = $("btn-restart");
    btn.disabled = true;
    btn.textContent = "Restarting…";
    msg("svc-msg", "", "");
    cockpit.spawn(["systemctl", "restart", UNIT], { superuser: "require", err: "message" })
      .then(function () {
        msg("svc-msg", "ok", "smbd restarted.");
      }, function (ex) {
        msg("svc-msg", "bad", "Restart failed: " + ex.message);
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = "Restart smbd";
        refreshStatus();
      });
  }

  /* ---------- Config file ---------- */
  function isDirty() { return $("editor").value !== original; }
  function updateDirty() {
    var d = isDirty();
    $("btn-save").disabled = !d;
    $("dirty").textContent = d ? "(unsaved changes)" : "";
  }

  function load() {
    msg("cfg-msg", "", "");
    return file.read().then(function (content, t) {
      tag = t;
      original = content === null ? "" : content;
      $("editor").value = original;
      $("editor").disabled = false;
      if (content === null) msg("cfg-msg", "warn", PATH + " does not exist yet. Saving will create it.");
      updateDirty();
    }, function (ex) {
      msg("cfg-msg", "bad", "Could not read " + PATH + ": " + ex.message);
    });
  }

  /* Run a command; always resolves to {ok, out, ex} (never rejects). */
  function run(argv, opts) {
    return new Promise(function (resolve) {
      cockpit.spawn(argv, opts).then(
        function (out) { resolve({ ok: true, out: out || "" }); },
        function (ex, data) { resolve({ ok: false, out: data || "", ex: ex }); }
      );
    });
  }

  /* Validate arbitrary text by writing it to a private temp file and running
     testparm on that. The real smb.conf is never touched. */
  async function validateText(text) {
    var mk = await run(["mktemp", "/tmp/smb.conf.XXXXXX"], { superuser: "require", err: "message" });
    if (!mk.ok)
      return { ok: false, out: "Could not create a temporary file: " + mk.ex.message };
    var tmp = mk.out.trim();
    try {
      await cockpit.file(tmp, { superuser: "require" }).replace(text);
      // stdout (the config dump) is discarded; stderr carries errors/warnings
      var r = await run(["sh", "-c", 'testparm -s "$1" >/dev/null', "sh", tmp],
                        { superuser: "require", err: "out" });
      var out = (r.out || "").split(tmp).join("(editor contents)").trim();
      // testparm exits 0 for unknown parameters, so treat those as errors too
      var unknown = /unknown parameter/i.test(out);
      if (!r.ok || unknown)
        return { ok: false, out: out || (r.ex && r.ex.message) || "testparm failed" };
      return { ok: true, out: out };
    } catch (ex) {
      return { ok: false, out: "Validation error: " + (ex.message || ex) };
    } finally {
      run(["rm", "-f", tmp], { superuser: "require" });
    }
  }

  function setBusy(busy) {
    $("btn-validate").disabled = busy;
    $("btn-reload").disabled = busy;
    $("btn-save").disabled = busy || !isDirty();
  }

  async function validateEditor() {
    setBusy(true);
    msg("cfg-msg", "", "Validating\u2026");
    var v = await validateText($("editor").value);
    if (v.ok)
      msg("cfg-msg", "ok",
          "Editor contents passed testparm." + (v.out ? "\nNotes:\n" + v.out : ""));
    else
      msg("cfg-msg", "bad", "Not valid. Nothing was written.\n" + v.out);
    setBusy(false);
  }

  async function save() {
    var text = $("editor").value;
    if (text && !text.endsWith("\n")) text += "\n";
    setBusy(true);
    msg("cfg-msg", "", "Validating\u2026");

    // 1. Validate first. A bad config never reaches /etc/samba/smb.conf.
    var v = await validateText(text);
    if (!v.ok) {
      msg("cfg-msg", "bad", "Not saved: testparm rejected this configuration. " +
                            "The file on disk is unchanged.\n" + v.out);
      setBusy(false);
      return;
    }

    // 2. Keep a dated backup of the current file (skipped if it doesn't exist yet).
    //    If the backup fails, abort so we never overwrite without a safety copy.
    var bk = await run(["sh", "-c",
      'if test -f "$1"; then f="$1.$(date +%Y%m%d-%H%M%S).bak"; cp -p "$1" "$f" && echo "$f"; fi',
      "sh", PATH], { superuser: "require", err: "message" });
    if (!bk.ok) {
      msg("cfg-msg", "bad", "Not saved: could not create a backup of the current file. " +
                            "The file on disk is unchanged.\n" + (bk.ex ? bk.ex.message : ""));
      setBusy(false);
      return;
    }
    var backupName = bk.out.trim().split("/").pop();

    // 3. Atomic replace; fails if the file changed on disk since we loaded it.
    var saved = false;
    try {
      tag = await new Promise(function (resolve, reject) {
        file.replace(text, tag).then(resolve, reject);
      });
      original = text;
      saved = true;
      $("editor").value = text;
      msg("cfg-msg", "ok",
          "Saved" + (backupName ? " (previous version kept as " + backupName + ")" : "") +
          ". Restart smbd to apply." +
          (v.out ? "\nNotes from testparm:\n" + v.out : ""));
    } catch (ex) {
      if (ex.problem === "change-conflict")
        msg("cfg-msg", "bad", "Not saved: the file changed on disk since you loaded it. " +
            "Use \u201CReload from disk\u201D (this discards your edits) and re-apply your changes.");
      else
        msg("cfg-msg", "bad", "Save failed: " + ex.message);
    }
    setBusy(false);
    updateDirty();
    listBackups();
    if (saved) refreshStatus();
  }

  /* ---------- Backups ---------- */
  var TS_GLOB = "[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]";

  function fmtStamp(ts) {  // 20261201-143052 -> 2026-12-01 14:30:52
    return ts.slice(0, 4) + "-" + ts.slice(4, 6) + "-" + ts.slice(6, 8) + " " +
           ts.slice(9, 11) + ":" + ts.slice(11, 13) + ":" + ts.slice(13, 15);
  }

  async function listBackups() {
    var ul = $("backup-list");
    var r = await run(["bash", "-c",
      'shopt -s nullglob; for f in "$1".' + TS_GLOB + '.bak; do echo "$f"; done',
      "bash", PATH], { superuser: "try", err: "message" });
    ul.textContent = "";
    if (!r.ok) {
      msg("bk-msg", "bad", "Could not list backups: " + (r.ex ? r.ex.message : ""));
      return;
    }
    msg("bk-msg", "", "");
    var files = r.out.split("\n").filter(Boolean).reverse();   // newest first
    if (!files.length) {
      var li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No backups yet.";
      ul.appendChild(li);
      return;
    }
    files.forEach(function (path) {
      var name = path.split("/").pop();
      var li = document.createElement("li");
      var left = document.createElement("div");
      var when = document.createElement("span");
      when.className = "when";
      when.textContent = fmtStamp(name.slice(-19, -4));
      var fn = document.createElement("span");
      fn.className = "fname";
      fn.textContent = name;
      left.appendChild(when);
      left.appendChild(fn);
      var btn = document.createElement("button");
      btn.className = "secondary";
      btn.textContent = "Load into editor";
      btn.addEventListener("click", function () { restoreBackup(path, name); });
      var del = document.createElement("button");
      del.className = "danger";
      del.textContent = "Delete";
      del.addEventListener("click", function () { deleteBackup(path, name, del); });
      var acts = document.createElement("div");
      acts.className = "row-actions";
      acts.appendChild(btn);
      acts.appendChild(del);
      li.appendChild(left);
      li.appendChild(acts);
      ul.appendChild(li);
    });
  }

  /* Manually delete one backup, after confirmation. The shell side refuses
     anything that isn't exactly smb.conf.<timestamp>.bak. */
  async function deleteBackup(path, name, btn) {
    if (!window.confirm("Are you sure you want to delete this backup?\n\n" + name +
                        "\n\nThis cannot be undone.")) return;
    btn.disabled = true;
    var r = await run(["bash", "-c",
      'p=$1; f=$2; case "$f" in ' +
      '"$p".' + TS_GLOB + '.bak) rm -f -- "$f" ;; ' +
      '*) echo "Refusing to delete $f" >&2; exit 1 ;; esac',
      "bash", PATH, path], { superuser: "require", err: "message" });
    await listBackups();
    if (r.ok)
      msg("bk-msg", "ok", "Deleted " + name + ".");
    else
      msg("bk-msg", "bad", "Could not delete " + name + ": " + (r.ex ? r.ex.message : ""));
  }

  /* Fills the editor only. Nothing is written until the user clicks Save. */
  async function restoreBackup(path, name) {
    if ($("editor").disabled) {
      msg("cfg-msg", "warn", "The current config hasn\u2019t loaded yet. Click \u201CReload from disk\u201D first.");
      return;
    }
    if (isDirty() && !window.confirm("Replace the unsaved edits in the editor with this backup?")) return;
    var r = await new Promise(function (resolve) {
      cockpit.file(path, { superuser: "try" }).read().then(
        function (c) { resolve({ ok: true, c: c }); },
        function (ex) { resolve({ ok: false, ex: ex }); });
    });
    if (!r.ok || r.c === null) {
      msg("cfg-msg", "bad", "Could not read " + name + (r.ex ? ": " + r.ex.message : "."));
      return;
    }
    $("editor").value = r.c;
    updateDirty();
    if (isDirty())
      msg("cfg-msg", "warn", "Loaded " + name + " into the editor. Nothing has been written yet. " +
          "Review it and click Save to apply it (the current file is backed up first, and the text is validated).");
    else
      msg("cfg-msg", "ok", name + " is identical to the current file.");
    $("editor").scrollIntoView({ block: "nearest" });
    $("editor").focus();
  }

  $("btn-bk-refresh").addEventListener("click", listBackups);
  $("editor").addEventListener("input", updateDirty);
  $("btn-save").addEventListener("click", save);
  $("btn-validate").addEventListener("click", validateEditor);
  $("btn-reload").addEventListener("click", function () {
    if (isDirty() && !window.confirm("Discard unsaved changes and reload from disk?")) return;
    load();
  });
  $("btn-restart").addEventListener("click", restart);
  $("btn-banner-restart").addEventListener("click", restart);
  $("btn-refresh").addEventListener("click", refreshStatus);

  window.addEventListener("beforeunload", function (e) {
    if (isDirty()) { e.preventDefault(); e.returnValue = ""; }
  });

  /* Only show the app in Administrative Access mode; otherwise show a message.
     allowed is null while Cockpit is still working it out (nothing shown yet). */
  var permission = (typeof cockpit.permission === "function")
    ? cockpit.permission({ admin: true }) : null;
  var wasAllowed = false;

  function updateAccess() {
    var allowed = permission ? permission.allowed : true;
    $("app-content").hidden = (allowed !== true);
    $("access-msg").hidden = (allowed !== false);
    if (allowed === true && !wasAllowed) {
      if (!isDirty()) load();          // keep unsaved edits if access was toggled off and on
      listBackups();
      refreshStatus();
    }
    wasAllowed = (allowed === true);
  }

  if (permission) permission.addEventListener("changed", updateAccess);
  updateAccess();
  window.setInterval(function () { if (wasAllowed) refreshStatus(); }, 5000);
})();
