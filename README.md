# cockpit-plugins

Cockpit is a pretty slick web management interface, but the functionality is sadly semi-sparse and plugins
are not well curated via a marketplace.

On the upside, plugins are exceptionally simple to create.  The official samples are based on a relatively
simple node build system.  However, the complexity of the build system is an optimization that is just not
needed in a server management interface.  

__shamelessly vibe-coded...  thanks claude__

## Installing

Each plugin is static html/javascript/css -- copy (or symlink) the desired folders into one of:

for your user account: `~/.local/share/cockpit/`

for the whole system: `/usr/local/share/cockpit/`

That's it.

Note: Changes to files in a user directory are not cached and will update on browser refresh.  Changes to system files are aggressively cached by Cockpit and pay require `systemctl restart cockpit.socket` to refresh.

## Plugins

### samba

A simplified samba plugin, that provides direct text based management of the /etc/samba/smb.conf file. 

It creates and manages backups, verifies the file format on save, and allows to restart the smbd service.

### task-manager

htop, for cockpit

### podman-compose

An opinionated podman-compose iterface.  

Expects a directory of projects (default ~/podman/<project-name>), and is server-side configurable in config.json.  Allows for authoring a compose file, and starting and stopping stacks and containers, as well as logging and terminal access to containers.

### remote-desktop

An integrated noVNC implementation.  Needs x11vnc installed on the server side.  See remote-desktop/README.md for details.

### wireguard

A trivial wireguard plugin - shows the configured interfaces and allows you to bring them up and down. Also can configure whether each interface shoudl start automatically on boot. 
