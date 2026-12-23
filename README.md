# daniel.network — Omarchy network widget with cellular (WWAN/LTE) support

A fork of Omarchy's stock [`omarchy.network`](https://github.com/basecamp/omarchy/tree/main/shell/plugins/panels/network)
bar widget that also understands mobile broadband modems.

## Why

Omarchy's network panel is built on Quickshell's `Networking` service, whose
`DeviceType` covers only `Wifi` and `Wired` — a WWAN modem is invisible to it.
With LTE as your only link, the widget reads **disconnected** and offers no way
to manage the connection.

This fork adds cellular via an `mmcli`/`nmcli` probe alongside the native
service (Quickshell cannot see modems, so there is nothing to bind to):

- Bar pill tracks the modem even with the panel closed, via `nmcli monitor` and
  ModemManager D-Bus event streams (plus ufw file watches); a 5s refresh timer
  runs only while the panel is open
- Signal bars, access technology (2G/3G/4G/5G) and carrier name in the hero
- CELLULAR section listing GSM connection profiles — click to connect, click
  again to drop the data bearer
- Cellular radio kill switch in the hero (same slot as the Wi-Fi one), plus an
  `omarchy-shell omarchy.network toggleWwan` IPC route
- Throughput/ping stats keep working: they ride the existing
  `omarchy-network-status` pipeline for whatever interface is routed

### When the modem wedges

A dead modem used to be indistinguishable from a healthy one with bad
reception: ModemManager reports signal `0` (one bar), often no operator, and
keeps the GSM profile `ACTIVE` even though the radio behind it is gone. The
panel now reads `modem.generic.state` and `power-state` and says so instead —
a red banner, an alert glyph in place of the signal bars, an urgent bar pill,
and a fault line in the hero.

Three states are treated as faults because none recover on their own:

| state | meaning |
| --- | --- |
| `failed` | ModemManager gave up after one bad init and never retries |
| `enabling` + `power: off` | a flap that never settles (enable is refused) |
| `disabled` + radio on | the user left the radio on; nothing will bring it back |

`searching`, and `enabling` whose power state is already `on`, stay silent —
that is what a normal resume looks like.

**Restart modem** starts the `wwan-recover` system unit, which owns the rooted
repair ladder (ModemManager restart → QMI reset → `AT+QPOWD=0` module power
cycle). The button only appears when that unit exists, so the plugin stays
portable. The unit and its 5-minute timer are host configuration, not part of
this plugin:

- `/usr/local/bin/wwan-recover`
- `/etc/systemd/system/wwan-recover.{service,timer}`

Profiles are created once with `nmcli` (`nmcli connection add type gsm …`);
the panel connects and disconnects them but never edits APN or SIM settings.

## Install

```bash
omarchy plugin add https://github.com/danielrod36/omarchy-network-wwan.git
```

(Replaces the stock network widget — the clone owns the `omarchy.network` IPC
target, so existing keybinds and `omarchy-shell` routes keep working.)

Requirements on the machine: `modemmanager` (daemon + mmcli), `networkmanager`,
`jq`. With no modem present the probe prints nothing and every cellular affordance
stays hidden — behaviour is identical to stock.

## Hotspot (share the cellular link)

The panel carries a **HOTSPOT** section with its own switch, and
`omarchy-network-hotspot` drives the whole transition:

```bash
omarchy-network-hotspot start          # or: omarchy network hotspot start
omarchy-network-hotspot stop           # restores the Wi-Fi link it took down
omarchy-network-hotspot toggle
omarchy-network-hotspot status         # key/value lines the panel parses
omarchy-network-hotspot qr             # Wi-Fi QR matrix for the AP
sudo omarchy-network-hotspot forward   # allow client traffic through ufw
```

One radio cannot be a station and an AP at the same time on this machine, so
starting the hotspot **turns the Wi-Fi client link off** and stopping it puts
the same profile back. That is the intent: the hotspot shares the cellular
link (through the tunnel) rather than rebroadcasting the Wi-Fi the machine is
sitting on. Turning Wi-Fi back on also takes the hotspot down, because the
radio can only do one.

Everything is NetworkManager's own AP + shared-IPv4 support — NM runs dnsmasq
for DHCP/DNS and installs the masquerade rule. No `hostapd`, no `create_ap`.

`ufw`'s default policies are **DROP** for input and forward, so a client needs
three separate openings, and missing any one looks identical from the client —
"connected, no internet":

| Opening | Needed for | Why it is easy to miss |
|---|---|---|
| FORWARD | client traffic out | default forward policy is DROP |
| INPUT udp/67 | DHCP leases | the DISCOVER arrives from `0.0.0.0`, so the rule cannot be subnet-scoped |
| INPUT tcp+udp/53 | DNS to dnsmasq | default input policy is DROP |

The panel names whichever is missing rather than gesturing at the firewall, and
offers a one-click `pkexec omarchy-network-hotspot forward` that installs all
three (four rules: forwarding, DHCP, UDP DNS, TCP DNS). They are persistent and
scoped to the AP interface; DNS covers both UDP and TCP 53 so truncated replies
can fall back to TCP. Firewall rules are matched by `-j ACCEPT`, interface,
port and protocol, so DROP rules never count as permission and an inactive
firewall is never reported as blocking clients.

## Layout

This repository is the plugin directory itself; the layout mirrors upstream:

```
manifest.json   # id: daniel.network (renamed from omarchy.network)
bin/            # omarchy-network-hotspot (AP state machine) and omarchy-network-wwan

Model.js        # pure logic: probe scripts, parsers, icons, labels
Panel.qml       # bar widget + popup panel
```

Offered upstream as [omacom/omarchy#10722](https://github.com/omacom/omarchy/pull/10722)
(the PR branch there is still the older two-commit WWAN proposal; `main` here
also carries hotspot sharing and wedged-modem reporting). Once merged, this
clone can be retired in favour of the stock widget.

## Tracking upstream

`main` is rebased onto upstream `quattro` (`30b046fdd`, December 2026), which
adds i18n formatting, `omarchy-network-wifi` CLI routing, the captive-portal
helper, OWE strength fallback, Wi-Fi row sync and the revealable passphrase
prompt. To compare against upstream movement:

```bash
git remote add omarchy https://github.com/omacom/omarchy.git
git fetch omarchy quattro
git diff HEAD:Model.js omarchy/quattro:shell/plugins/panels/network/Model.js
```

The feature is also offered upstream; once merged there, this clone can be
retired in favour of the stock widget.
