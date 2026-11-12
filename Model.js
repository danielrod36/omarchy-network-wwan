function parseNetworkStatus(raw) {
  var parts = String(raw || "disconnected\t\t\t").replace(/\r?\n+$/, "").split("\t")
  return {
    kind: parts[0] || "disconnected",
    label: parts[1] || "",
    signalStrength: parts[2] ? parseInt(parts[2], 10) : -1,
    frequency: parts[3] || ""
  }
}

function wifiIconFor(strength) {
  var icons = ["󰤯", "󰤟", "󰤢", "󰤥", "󰤨"]
  var index = Math.max(0, Math.min(4, Math.ceil(strength / 20) - 1))
  return icons[index]
}

// A known plain-HTTP endpoint lets the network redirect the browser to its
// login page. Never execute or automatically open an untrusted Location header.
var captivePortalUrl = "http://ping.archlinux.org/nm-check.txt"

function connectivityState(kind, connectivity, states, checksEnabled) {
  if (kind === "disconnected") return "none"
  // Ignore stale cached results when the operator has disabled probing.
  if (!checksEnabled) return "unknown"
  if (connectivity === states.Portal) return "portal"
  if (connectivity === states.Limited) return "limited"
  if (connectivity === states.Full) return "full"
  if (connectivity === states.None) return "none"
  return "unknown"
}

function connectionIcon(kind, signalStrength, connectivity, brokenModem) {
  var restricted = connectivity === "portal" || connectivity === "limited"
  if (kind === "wifi") return restricted ? "󰤩" : wifiIconFor(signalStrength)
  if (kind === "ethernet") return restricted ? "󰈂" : "󰈀"
  // A hotspot is the machine serving clients, not joining a network, so the
  // signal bars say nothing; the access-point glyph does.
  if (kind === "hotspot") return "󰀃"
  // Cellular bars come from ModemManager's signal quality; a modem that gave
  // up gets an alert glyph instead, because one bar would read as weak signal.
  if (kind === "wwan") return wwanIconFor(signalStrength, brokenModem)
  // With no other link up, the modem *is* the story, so its fault shows here
  // rather than the generic disconnected glyph.
  if (kind === "disconnected" && brokenModem) return wwanAlertIcon()
  return "󰤮"
}

// ModemManager writes "--" into JSON fields that do not apply (no operator
// yet, a live modem with nothing failed). Treat that, and the empty string,
// as absence so callers can test truthiness directly.
function normalizeModemField(value) {
  var text = String(value === undefined || value === null ? "" : value).trim()
  return text === "--" ? "" : text
}

// Which modem states mean "this will not connect on its own". Three cases,
// all observed on the EG25 in this machine:
//
//   failed                      ModemManager gave up after one bad init and
//                               never retries -- it sits dead until restart.
//   enabling + power off        A flap that never settles: MM asks the module
//                               to enable while its power state is still off,
//                               the module answers "Invalid transition", and
//                               the pair loops forever every ~2s. A healthy
//                               enabling already reads power on.
//   disabled + radio enabled    The user-facing radio switch is on, so the
//                               modem was not switched off deliberately, but
//                               nothing will bring it back by itself.
//
// `searching`, `registered`, `connected` and a brief `enabling` with power on
// are all healthy and must never be reported as faults.
function wwanBroken(status) {
  if (!status || !status.available) return false
  var state = String(status.state || "")
  if (state === "failed") return true
  if (state === "enabling" && String(status.power || "") === "off") return true
  if (state === "disabled" && String(status.radio || "") === "enabled") return true
  return false
}

// Human wording for the fault. Empty means "nothing to report".
function wwanFaultLabel(status) {
  if (!wwanBroken(status)) return ""
  var state = String(status.state || "")
  if (state === "enabling") return "Modem not responding"
  if (state === "disabled") return "Modem disabled"
  var reason = String(status.failedReason || "")
  if (reason === "sim-missing") return "Modem failed: no SIM detected"
  if (reason === "sim-error") return "Modem failed: SIM error"
  if (reason === "sim-locked") return "Modem failed: SIM locked"
  if (reason === "sim-busy") return "Modem failed: SIM busy"
  if (reason === "") return "Modem failed"
  return "Modem failed: " + reason
}

// A dead modem still reports signal 0, which draws one bar and reads as a weak
// signal rather than a broken radio, and the operator field is often blank, so
// the hero loses its name too. Both get their own treatment instead.
function wwanAlertIcon() {
  return "󰅙"
}

// Cellular signal bars, mirroring wifiIconFor's five steps. ModemManager
// reports percent signal quality on the same 0-100 scale as NM's Wi-Fi
// SIGNAL, so the bucketing carries over unchanged. A dead modem reports 0,
// which would draw a misleading one bar, hence the separate alert glyph.
function wwanIconFor(strength, broken) {
  if (broken) return wwanAlertIcon()
  var icons = ["󰣽", "󰣴", "󰣶", "󰣸", "󰣺"]
  var index = Math.max(0, Math.min(4, Math.ceil(strength / 20) - 1))
  return icons[index]
}

// ModemManager access-technology names -> the marketing labels people
// expect beside the carrier name.
function accessTechLabel(tech) {
  var value = String(tech || "").toLowerCase()
  if (value === "nr5g" || value === "5gnr" || value === "5g") return "5G"
  if (value === "lte" || value === "lte-a" || value === "4g") return "4G"
  if (value === "umts" || value === "hsdpa" || value === "hsupa" || value === "hspa" || value === "3g") return "3G"
  if (value === "gsm" || value === "edge" || value === "gprs" || value === "2g") return "2G"
  return ""
}

// Output of the wwan probe script (wwanStatusScript): one tab-separated
// `wwan` header line followed by one `profile` line per GSM connection
// profile. Empty input means no modem (or no mmcli) -- the panel then
// reports cellular as simply unavailable.
function parseWwanStatus(raw) {
  var status = {
    available: false,
    state: "",
    failedReason: "",
    power: "",
    signal: -1,
    tech: "",
    operator: "",
    radio: "",
    netdev: "",
    netif: "",
    profiles: []
  }
  var lines = String(raw || "").replace(/\r?\n+$/, "").split("\n")

  for (var i = 0; i < lines.length; i++) {
    var parts = lines[i].split("\t")
    if (parts[0] === "wwan" && parts.length >= 7) {
      status.available = true
      status.state = parts[1] || ""
      // ModemManager reports "--" for both of these when they do not apply;
      // that sentinel must never reach the UI as if it were a value.
      status.failedReason = normalizeModemField(parts[2])
      status.power = normalizeModemField(parts[3])
      status.signal = parts[4] !== "" ? parseInt(parts[4], 10) : -1
      status.tech = parts[5] || ""
      status.operator = normalizeModemField(parts[6])
      status.radio = parts[7] || ""
      // NM names the broadband device by its control netdev (cdc-wdm0), but
      // the IP interface carrying the bearer can differ (wwan0); callers
      // relabel details by netif and act on the device by netdev.
      status.netdev = parts[8] || ""
      status.netif = parts[9] || parts[8] || ""
    } else if (parts[0] === "profile" && parts.length >= 4) {
      status.profiles.push({
        name: parts[1] || "",
        uuid: parts[2] || "",
        active: parts[3] === "yes"
      })
    }
  }

  status.profiles.sort(function(a, b) { return a.active === b.active ? 0 : (a.active ? -1 : 1) })
  return status
}

function formatHeaderSpeed(mbps) {
  var v = parseInt(mbps, 10)
  if (!v || v < 0) return ""
  if (v >= 1000) return (v / 1000).toFixed(v % 1000 === 0 ? 0 : 1) + "gbit"
  return v + "mbit"
}

function formatHeaderFreq(mhz) {
  var v = parseFloat(mhz)
  if (!v) return ""

  if (v >= 2400 && v < 2500) return "2.4ghz"
  if (v >= 4900 && v < 5925) return "5ghz"
  if (v >= 5925 && v < 7125) return "6ghz"
  if (v >= 57000 && v < 71000) return "60ghz"

  var ghz = v / 1000
  return ghz.toFixed(ghz % 1 === 0 ? 0 : 1) + "ghz"
}

// Wi-Fi band state belongs in the selector section, not beside the hero name.
// Ethernet has no equivalent selector, so keep its negotiated link speed here;
// cellular shows its access technology and signal instead.
function headerDetail(info) {
  var value = info || {}
  if (value.type === "ethernet") return formatHeaderSpeed(value.speed || "")
  if (value.type === "wwan") return wwanDetail(value)
  return ""
}

// "4G · 68%" beside the hero name -- the access technology is the cellular
// equivalent of the wired link speed that rides the header there. The fields
// are pinned onto `info` by the panel when the routed interface is the modem.
function wwanDetail(value) {
  var parts = []
  var tech = accessTechLabel(value.wwan_tech) || String(value.wwan_tech || "").toUpperCase()
  if (tech) parts.push(tech)
  if (value.wwan_signal !== undefined && value.wwan_signal >= 0) parts.push(value.wwan_signal + "%")
  return parts.join(" · ")
}

function bandLabel(band) {
  if (band === "auto") return "Auto"
  if (!band) return ""
  return band + "ghz"
}

// Under Automatic the pills are hidden, so the header carries the live band
// instead -- "WI-FI BAND: 2.4GHZ". Once a band is pinned the pills are on
// screen and say it themselves, so the header drops back to a plain label.
function bandSectionTitle(selected, current) {
  if (selected !== "auto") return "WI-FI BAND"

  var label = bandLabel(current)
  if (label === "") return "WI-FI BAND"

  return "WI-FI BAND: " + label.toUpperCase()
}

function bandTooltip(band) {
  if (band === "auto") return "Let Wi-Fi pick the band"
  if (!band) return ""
  return "Stay on " + bandLabel(band)
}

function parseBandStatus(raw) {
  var next = parseKeyValue(raw)
  var tokens = String(next.available || "").split(" ")
  var available = []

  for (var i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "") available.push(tokens[i])
  }

  return {
    band: next.band || "",
    selected: next.selected || "auto",
    available: available
  }
}

function decodeIwSsid(value) {
  var raw = String(value || "")

  try {
    var encoded = ""

    for (var i = 0; i < raw.length; i++) {
      if (raw[i] === "\\" && raw[i + 1] === "x" && /^[0-9a-f]{2}$/i.test(raw.substring(i + 2, i + 4))) {
        var hex = raw.substring(i + 2, i + 4)
        var byte = parseInt(hex, 16)
        encoded += byte < 32 || byte === 127 ? encodeURIComponent(raw.substring(i, i + 4)) : "%" + hex
        i += 3
      } else {
        encoded += encodeURIComponent(raw[i])
      }
    }

    return decodeURIComponent(encoded)
  } catch (error) {
    return raw
  }
}

function parseKeyValue(raw) {
  var next = {}
  var lines = String(raw || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    if (!line) continue
    var idx = line.indexOf("\t")
    if (idx === -1) continue
    var key = line.substring(0, idx)
    var value = line.substring(idx + 1)
    next[key] = key === "ssid" ? decodeIwSsid(value) : value.trim()
  }
  return next
}

function throughputState(previous, next, now) {
  var prev = previous || {}
  var sample = next || {}
  var iface = sample.iface || ""
  var rx = parseFloat(sample.rx_bytes || "0")
  var tx = parseFloat(sample.tx_bytes || "0")
  var previousTime = Number(prev.prevSampleTime || 0)

  if (iface !== (prev.prevIface || "") || previousTime === 0) {
    return {
      prevIface: iface,
      prevRxBytes: rx,
      prevTxBytes: tx,
      prevSampleTime: now,
      downloadRate: 0,
      uploadRate: 0
    }
  }

  var downloadRate = Number(prev.downloadRate || 0)
  var uploadRate = Number(prev.uploadRate || 0)
  var dt = now - previousTime
  if (dt > 0) {
    downloadRate = Math.max(0, (rx - Number(prev.prevRxBytes || 0)) / dt)
    uploadRate = Math.max(0, (tx - Number(prev.prevTxBytes || 0)) / dt)
  }

  return {
    prevIface: iface,
    prevRxBytes: rx,
    prevTxBytes: tx,
    prevSampleTime: now,
    downloadRate: downloadRate,
    uploadRate: uploadRate
  }
}

function pingSampleValue(raw) {
  var value = parseFloat(raw)
  if (!isFinite(value) || value < 0) return null
  return value
}

function appendPingSample(samples, raw, limit) {
  var values = Array.isArray(samples) ? samples.slice() : []

  values.push(pingSampleValue(raw))
  while (values.length > limit) values.shift()

  return values
}

function averagePingLatency(samples, limit) {
  var values = Array.isArray(samples) ? samples : []
  var sampleLimit = Math.max(1, parseInt(limit, 10) || values.length || 1)
  var total = 0
  var count = 0

  for (var i = Math.max(0, values.length - sampleLimit); i < values.length; i++) {
    var value = values[i]
    if (typeof value !== "number" || !isFinite(value) || value < 0) continue
    total += value
    count++
  }

  return count > 0 ? total / count : -1
}

function pingPacketLossPercent(samples) {
  var values = Array.isArray(samples) ? samples : []
  if (values.length === 0) return 0

  var lost = 0
  for (var i = 0; i < values.length; i++) {
    if (values[i] === null) lost++
  }

  return Math.round((lost / values.length) * 100)
}

function formatPacketLoss(percent, hasSamples) {
  if (hasSamples === false) return "--"

  var value = parseInt(percent, 10)
  if (!value || value < 0) return "0%"
  return value + "%"
}

function pingLatencyState(previous, next, limit, averageLimit) {
  var prev = previous || {}
  var sample = next || {}
  var iface = sample.iface || ""
  var window = Math.max(1, parseInt(limit, 10) || 5)
  var averageWindow = Math.max(1, parseInt(averageLimit, 10) || window)
  var reset = iface === "" || iface !== (prev.pingIface || "")
  var routerSamples = reset ? [] : prev.routerPingSamples
  var internetSamples = reset ? [] : prev.internetPingSamples

  routerSamples = sample.router_ping_ms === undefined ? [] : appendPingSample(routerSamples, sample.router_ping_ms, window)
  internetSamples = sample.internet_ping_ms === undefined ? [] : appendPingSample(internetSamples, sample.internet_ping_ms, window)

  return {
    pingIface: iface,
    routerPingSamples: routerSamples,
    internetPingSamples: internetSamples,
    routerPingLatency: averagePingLatency(routerSamples, averageWindow),
    internetPingLatency: averagePingLatency(internetSamples, averageWindow),
    internetPingPacketLoss: pingPacketLossPercent(internetSamples)
  }
}

function formatBytes(bytes) {
  var n = Number(bytes)
  if (!isFinite(n) || n < 0) n = 0
  if (n < 1024) return Math.round(n) + " B"
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB"
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB"
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB"
}

function formatRate(bytesPerSec) {
  return formatBytes(bytesPerSec) + "/s"
}

// `hasSamples` false means no probe has come back yet, which is different from
// a probe that timed out. The rows stay mounted through that gap and read "--"
// so the grid doesn't reflow a second after the panel opens.
function formatPingLatency(ms, hasSamples) {
  if (hasSamples === false) return "--"

  var value = parseFloat(ms)
  if (!isFinite(value) || value < 0) return "Timeout"
  return value.toFixed(value > 0 && value < 10 ? 1 : 0) + " ms"
}

function wifiRow(network) {
  if (!network) return null
  // Primitives only: rows become list-model data, so a WifiNetwork here puts a
  // live QObject wrapper in every delegate's var property. NetworkManager churn
  // (scans, AP removals) can destroy the object while a delegate is still
  // incubating, which segfaults quickshell in wrap_slowPath on the dangling
  // wrapper. Callers that need the object resolve it via networkForSsid().
  return {
    connected: !!network.connected,
    known: !!network.known,
    ssid: network.name || "",
    signal: Math.round((network.signalStrength || 0) * 100),
    security: network.security
  }
}

function sortWifiRows(rows) {
  var nets = Array.isArray(rows) ? rows.slice() : []
  nets.sort(function(a, b) {
    if (a.connected !== b.connected) return a.connected ? -1 : 1
    if (a.known !== b.known) return a.known ? -1 : 1
    return b.signal - a.signal
  })
  return nets
}

function wifiSectionTitle(wifiNetworks, index) {
  var networks = Array.isArray(wifiNetworks) ? wifiNetworks : []
  if (index < 0 || index >= networks.length) return ""

  var net = networks[index]
  if (!net) return ""

  if (net.known && index === 0) return "KNOWN NETWORKS"
  if (!net.known && (index === 0 || (networks[index - 1] && networks[index - 1].known))) return "OTHER NETWORKS"
  return ""
}

// OWE (Enhanced Open) encrypts traffic without authenticating the user, so it
// has no credentials to collect. The panel's lock is a credentials-required
// affordance, so OWE should neither show it nor open its attached prompt.
function requiresCredentials(security, openSecurity, oweSecurity) {
  // Only explicit passwordless types bypass the prompt. Unknown security
  // stays credentialed as the conservative fallback.
  return security !== openSecurity && security !== oweSecurity
}

function canForgetNetwork(network) {
  return !!(network && network.known && !network.connected)
}

// The password arrives on stdin and reaches nmcli through the scriptable
// `connection edit` editor -- argv is world-readable in /proc, so the secret
// must never be an argument (printf is a bash builtin, so no process spawns
// with it either).
var enterpriseConnectScript =
  "u=$(uuidgen); IFS= read -r pw;" +
  " nmcli connection add type wifi con-name \"$1\" ssid \"$1\" connection.uuid \"$u\"" +
  " wifi-sec.key-mgmt wpa-eap 802-1x.eap peap 802-1x.phase2-auth mschapv2" +
  " 802-1x.identity \"$2\" 802-1x.auth-timeout 8 >/dev/null" +
  " && printf 'set 802-1x.password %s\\nsave\\nquit\\n' \"$pw\" | nmcli connection edit uuid \"$u\" >/dev/null" +
  " && nmcli connection up uuid \"$u\"" +
  " || { nmcli connection delete uuid \"$u\" >/dev/null 2>&1; false; }"

// One-shot cellular probe, same shape as enterpriseConnectScript above.
// mmcli carries modem-wide truth (state, failure reason, power, registration,
// signal quality, access technology, operator); nmcli carries the radio kill
// switch and the GSM connection profiles. Emits a `wwan` header line then one
// `profile` line per profile; prints nothing at all when there is no modem (or
// no mmcli), which parseWwanStatus reads as "unavailable".
//
// state-failed-reason is why the modem object is dead: "sim-missing" here is
// routinely wrong (ModemManager reports it whenever its own QMI init failed,
// even with a working SIM), so it is surfaced as a reason string and left for
// the UI to word, not acted on. power-state distinguishes "the radio is off"
// from "the modem is broken", which otherwise look identical.
//
// Profile lines are split from the right so an escaped colon inside a profile
// name cannot misalign the UUID/active fields.
var wwanStatusScript =
  "m=$(mmcli -J -m any 2>/dev/null); " +
  "dev=$(nmcli -t -f DEVICE,TYPE device 2>/dev/null | awk -F: '$2 == \"gsm\" { print $1; exit }'); " +
  "[ -n \"$m\" ] || [ -n \"$dev\" ] || exit 0; " +
  "radio=$(nmcli -t -f wwan radio 2>/dev/null); " +
  "netif=$(nmcli -g GENERAL.IP-IFACE device show \"$dev\" 2>/dev/null); " +
  "[ -n \"$netif\" ] || netif=\"$dev\"; " +
  "if [ -n \"$m\" ] && vals=$(printf '%s' \"$m\" | jq -r '[(.modem.generic.state // \"\"), (.modem.generic[\"state-failed-reason\"] // \"\"), (.modem.generic[\"power-state\"] // \"\"), (.modem.generic[\"signal-quality\"].value // -1), (.modem.generic[\"access-technologies\"][0] // \"\"), ((.modem[\"3gpp\"][\"operator-name\"] // .modem[\"3gpp\"][\"operator-code\"]) // \"\")] | @tsv' 2>/dev/null) && [ -n \"$vals\" ]; then " +
  "printf 'wwan\\t%s\\t%s\\t%s\\t%s\\n' \"$vals\" \"$radio\" \"$dev\" \"$netif\"; " +
  "else " +
  "printf 'wwan\\t\\t\\t\\t\\t\\t\\t%s\\t%s\\t%s\\n' \"$radio\" \"$dev\" \"$netif\"; fi; " +
  "nmcli -t -f NAME,UUID,ACTIVE,TYPE connection show 2>/dev/null | awk '$0 ~ /:gsm$/ { line=$0; sub(/:gsm$/, \"\", line); active=line; sub(/^.*:/, \"\", active); sub(/:[^:]*$/, \"\", line); uuid=line; sub(/^.*:/, \"\", uuid); sub(/:[^:]*$/, \"\", line); name=line; gsub(/\\\\:/, \":\", name); printf \"profile\\t%s\\t%s\\t%s\\n\", name, uuid, active }'"

// One-shot hotspot probe (omarchy-network-hotspot status): plain key/value
// lines naming the AP interface, whether that interface can host an AP, the
// live address/SSID/client count, and whether ufw forwards for it. The script
// prints nothing if nmcli is missing, which parses as simply unavailable.
function parseHotspotStatus(raw) {
  var values = parseKeyValue(raw)
  var clients = parseInt(values.clients, 10)
  return {
    available: values.iface !== undefined,
    active: values.state === "yes",
    iface: values.iface || "",
    address: values.address || "",
    ssid: values.ssid || "",
    // ap=no means the radio cannot host an AP at all, not that it is off.
    apCapable: values.ap === "yes",
    // ufw drops forwarded packets and inbound DHCP/DNS by default. A client
    // needs all three openings: without forwarding it has an address and no
    // route out, and without DHCP it never gets an address at all, so each is
    // reported separately rather than collapsed into one "blocked" bit.
    forward: values.forward === "yes",
    dhcp: values.dhcp === "yes",
    dns: values.dns === "yes",
    clients: isNaN(clients) ? 0 : clients
  }
}

// True when a client would be stranded: the hotspot is up but one of the
// firewall openings a client needs is missing. The value names them in the
// order they are hit, so the panel can say what to fix rather than just that
// something is wrong.
function hotspotBlocked(status) {
  var value = status || {}
  if (!value.active) return ""
  var missing = []
  if (!value.dhcp) missing.push("DHCP")
  if (!value.dns) missing.push("DNS")
  if (!value.forward) missing.push("forwarding")
  return missing.join(", ")
}

// What the hotspot is actually sharing. The point of the feature is the
// cellular link over the tunnel, so the panel states that rather than
// implying the hotspot rebroadcasts whatever Wi-Fi the machine was on.
function hotspotEgress(wwan) {
  if (wwan && wwan.available && wwan.state === "connected") {
    // The access technology is what fits on the hero meta line beside the
    // switches; the carrier name is spelled out in the body's Sharing row.
    return accessTechLabel(wwan.tech) || wwan.operator || "Cellular"
  }
  if (wwan && wwan.available) return "Cellular"
  return ""
}

// The carrier as the body's Sharing row states it, independent of what the
// hero meta abbreviates to.
function hotspotCarrier(wwan) {
  if (!wwan || !wwan.available) return ""
  return wwan.operator || "Cellular"
}

function networkFailureReason(reason, needsCredentials, reasons) {
  var r = reasons || {}
  if (needsCredentials && reason === r.NoSecrets) return "Passphrase required"
  if (needsCredentials && reason === r.WifiAuthTimeout) return "Wrong password"
  if (reason === r.WifiNetworkLost) return "Network lost"
  if (reason === r.WifiClientDisconnected) return "Disconnected"
  if (reason === r.WifiClientFailed) return "Connection failed"
  return "Failed to connect"
}

// Whether a failed connect should reopen the passphrase prompt. NoSecrets
// means credentials are missing only for a network that actually uses them.
// An auth timeout on such a network means the saved passphrase is wrong (the
// same profile a first failed attempt leaves behind as "known"), so the user
// needs a chance to re-enter it -- connectWithPsk overwrites the stored PSK on
// submit.
function shouldRepromptPassphrase(reason, needsCredentials, reasons) {
  var r = reasons || {}
  if (!needsCredentials) return false
  return reason === r.NoSecrets || reason === r.WifiAuthTimeout
}

if (typeof module !== "undefined") {
  module.exports = {
    parseNetworkStatus: parseNetworkStatus,
    connectivityState: connectivityState,
    captivePortalUrl: captivePortalUrl,
    wifiIconFor: wifiIconFor,
    connectionIcon: connectionIcon,
    formatHeaderSpeed: formatHeaderSpeed,
    formatHeaderFreq: formatHeaderFreq,
    headerDetail: headerDetail,
    bandLabel: bandLabel,
    bandSectionTitle: bandSectionTitle,
    bandTooltip: bandTooltip,
    parseBandStatus: parseBandStatus,
    decodeIwSsid: decodeIwSsid,
    wwanIconFor: wwanIconFor,
    wwanAlertIcon: wwanAlertIcon,
    wwanBroken: wwanBroken,
    wwanFaultLabel: wwanFaultLabel,
    accessTechLabel: accessTechLabel,
    parseWwanStatus: parseWwanStatus,
    wwanDetail: wwanDetail,
    wwanStatusScript: wwanStatusScript,
    parseKeyValue: parseKeyValue,
    throughputState: throughputState,
    pingLatencyState: pingLatencyState,
    pingPacketLossPercent: pingPacketLossPercent,
    formatPacketLoss: formatPacketLoss,
    formatBytes: formatBytes,
    formatRate: formatRate,
    formatPingLatency: formatPingLatency,
    wifiRow: wifiRow,
    sortWifiRows: sortWifiRows,
    wifiSectionTitle: wifiSectionTitle,
    requiresCredentials: requiresCredentials,
    canForgetNetwork: canForgetNetwork,
    enterpriseConnectScript: enterpriseConnectScript,
    networkFailureReason: networkFailureReason,
    shouldRepromptPassphrase: shouldRepromptPassphrase,
    parseHotspotStatus: parseHotspotStatus,
    hotspotEgress: hotspotEgress,
    hotspotCarrier: hotspotCarrier,
    hotspotBlocked: hotspotBlocked
  }
}
