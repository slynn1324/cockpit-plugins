# Remote Desktop (Cockpit plugin)

A Cockpit page that shows the machine's real screen (the X display on the physical console) in the browser,
using a bundled copy of noVNC. It works at the login screen, before anyone has logged in, and mirrors what is
on the monitor afterwards.

The browser talks to Cockpit, and Cockpit's bridge opens a TCP connection to `127.0.0.1:5900` on the server,
where **x11vnc** is listening. Cockpit's login is the only gate. There is no separate VNC password, no
websockify, and no extra open port.

The VNC target (`127.0.0.1:5900`) is fixed in `plugin.js` and cannot be changed from the UI.

## Server requirements

| Requirement | Why |
|---|---|
| Debian 13 (trixie) with XFCE and **LightDM**, running an **X11** session | x11vnc captures an X display. It does not work with Wayland. |
| **Cockpit** (`cockpit-ws`, `cockpit-bridge`, `cockpit-system`) | Hosts the plugin and relays the VNC connection. Debian 13 ships 337. Newer builds are in `trixie-backports`. |
| **x11vnc** | The VNC server that mirrors the display. |
| **xfce4-screensaver**, with `light-locker` removed | light-locker locks by switching to a new login screen on another X display, which x11vnc is not attached to. |
| **systemd-logind** (`loginctl`) | The wrapper script uses it to find the display that is currently in front. |
| Display blanking (DPMS) turned off | A blanked display makes the VNC view black and sluggish. |

Not needed: websockify, the Debian `novnc` package, or any audio stack. noVNC is bundled in `novnc.js`.

## Install

### 1. Packages

```bash
sudo apt install x11vnc xfce4-screensaver
sudo apt remove light-locker
```

Log out and back in so xfce4-screensaver takes over locking.

### 2. The x11vnc wrapper

_it may be possible that with this wrapper, switching off light-locker may not be as required, but untested_

x11vnc must follow whichever X display is in front (the login screen, your session, or a switch-user login
screen). Save this as `/usr/local/bin/x11vnc-follow` and run `sudo chmod +x` on it:

```bash
#!/bin/bash
# Runs x11vnc against whichever X display is currently in front on seat0
# (login screen, your session, or a switch-user greeter), and moves it
# when that changes.
# add -noxdamage if having display corruption issues, but DAMAGE (identifies partial screen updates) greatly improves performance
OPTS=(-nopw -forever -localhost)

active_display() {
    local sid
    sid=$(loginctl show-seat seat0 -p ActiveSession --value 2>/dev/null) || return 0
    [ -n "$sid" ] || return 0
    loginctl show-session "$sid" -p Display --value 2>/dev/null || true
}

child=
trap '[ -n "$child" ] && kill "$child" 2>/dev/null; exit 0' TERM INT

while true; do
    d=$(active_display)
    if [ -z "$d" ] || [ ! -e "/var/run/lightdm/root/$d" ]; then
        sleep 2; continue
    fi
    /usr/bin/x11vnc -display "$d" -auth "/var/run/lightdm/root/$d" "${OPTS[@]}" &
    child=$!
    while kill -0 "$child" 2>/dev/null; do
        sleep 2
        n=$(active_display)
        [ -n "$n" ] && [ "$n" != "$d" ] && break
    done
    kill "$child" 2>/dev/null; wait "$child" 2>/dev/null; child=
    sleep 1
done
```

`-localhost` keeps raw VNC off the network, `-nopw` leaves out the VNC password, and the sessions are not
shared, so a new viewer replaces an existing one.

### 3. The systemd service

Save as `/etc/systemd/system/x11vnc.service`. The plugin's Restart button restarts a unit with exactly this
name.

```ini
[Unit]
Description=x11vnc (follows the active X display on seat0)
After=display-manager.service
Requires=display-manager.service

[Service]
ExecStart=/usr/local/bin/x11vnc-follow
Restart=always
RestartSec=2
TimeoutStopSec=5

[Install]
WantedBy=graphical.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now x11vnc
ss -tlnp | grep 5900        # must show 127.0.0.1:5900, never 0.0.0.0 or *
```

### 4. Never blank the display

For the session, turn off "Display power management" under Settings, Power Manager, Display, and turn off
the idle screensaver in Settings, Screensaver. For the login screen, create
`/etc/lightdm/lightdm.conf.d/50-no-blank.conf`:

```ini
[Seat:*]
xserver-command=X -s 0 -dpms
```

Reboot to apply it. If the monitor is powered off by hand, check that the output stays active
(`xrandr | grep ' connected'`). A cheap VGA dummy plug fixes a connector that drops out when the monitor
loses power.

### 5. The plugin

```bash
sudo tar -xzf remote-desktop-cockpit-plugin.tar.gz -C /usr/share/cockpit/
```

Reload Cockpit. A "Remote Desktop" entry appears in the menu.

## Using it

- The page opens **disconnected**. Click **Connect**.
- It **disconnects when you navigate away** from the page and shows the live screen again when you reconnect.
- If the connection drops (a restart, or a login or logout), it retries on its own.
- **Restart x11vnc** needs Cockpit's **administrative access**. Without it you get a dialog saying so.
- **Full screen** uses the browser's full-screen mode. Press Esc to exit.

## Security notes

- Anyone logged in to Cockpit can open the plugin. Any local account can also connect to
  `127.0.0.1:5900`, because there is no VNC password. This is meant for a single-admin machine.
- x11vnc must stay bound to `127.0.0.1`. Do not remove `-localhost`.
- Do not expose port 5900 through a firewall or reverse proxy.

## Troubleshooting

| Symptom | Check |
|---|---|
| "The remote desktop service is not reachable" | `systemctl status x11vnc` and `journalctl -u x11vnc -n 30` |
| Black screen | `who` shows which display your session is on. The wrapper follows it automatically. If blanking is the cause, see step 4. |
| Slow or laggy | Display blanking; the XFCE compositor (Settings, Window Manager Tweaks); an old x11vnc left running (`pgrep -a x11vnc` should show one line) |
| Restart button shows the admin dialog | Turn on administrative access (the "Limited access" button at the top of Cockpit) and try again |
| Cockpit itself spikes CPU on refresh | A known `cockpit-tls` problem in some Cockpit versions. Try a newer build from `trixie-backports`. |
