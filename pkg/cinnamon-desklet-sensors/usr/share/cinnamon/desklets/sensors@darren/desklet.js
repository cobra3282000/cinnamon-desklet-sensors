const Desklet = imports.ui.desklet;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Pango = imports.gi.Pango;
const Mainloop = imports.mainloop;
const Lang = imports.lang;

const UUID = "sensors@darren";

const CHIP_NAMES = {
    "k10temp": "CPU",
    "zenpower": "CPU",
    "coretemp": "CPU",
    "nvme": "NVMe",
    "amdgpu": "GPU",
    "nouveau": "GPU",
    "i915": "GPU",
    "nvidia": "GPU",
    "nct6683": "Motherboard",
    "nct6686": "Motherboard",
    "nct6687": "Motherboard",
    "nct6775": "Motherboard",
    "nct6776": "Motherboard",
    "nct6779": "Motherboard",
    "nct6791": "Motherboard",
    "nct6792": "Motherboard",
    "nct6793": "Motherboard",
    "nct6795": "Motherboard",
    "nct6796": "Motherboard",
    "nct6797": "Motherboard",
    "nct6798": "Motherboard",
    "it87": "Motherboard",
    "asin": "Motherboard",
    "acpitz": "ACPI",
    "thinkpad": "ThinkPad",
    "battery": "Battery",
    "hidpp_battery_0": "Battery"
};

const CPU_CHIPS = ["k10temp", "zenpower", "coretemp"];
const GPU_CHIPS = ["amdgpu", "nouveau", "i915", "nvidia"];

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function decodeText(bytes) {
    try {
        if (typeof TextDecoder !== "undefined")
            return new TextDecoder("utf-8").decode(bytes);
    } catch (e) {}
    return bytes.toString();
}

function readTextFile(path) {
    try {
        let result = GLib.file_get_contents(path);
        if (result && result[0])
            return decodeText(result[1]).trim();
    } catch (e) {}
    return null;
}

function listDirectory(path, wantDirectories) {
    let names = [];
    try {
        let dir = Gio.File.new_for_path(path);
        let enumerator = dir.enumerate_children("standard::name,standard::type",
            Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            let isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
            if (wantDirectories === undefined || isDir === wantDirectories)
                names.push(info.get_name());
        }
        enumerator.close(null);
    } catch (e) {
        global.logError("Sensor Monitor: could not list " + path + ": " + e);
    }
    return names;
}

function friendlyChipName(chip) {
    if (CHIP_NAMES[chip])
        return CHIP_NAMES[chip];
    if (/^r8169/.test(chip))
        return "Ethernet";
    if (/^(iwlwifi|ath|mt79|rtw)/.test(chip))
        return "Wi-Fi";
    if (/^nvme/.test(chip))
        return "NVMe";
    if (/^nct6/.test(chip))
        return "Motherboard";
    return chip;
}

function chipPriority(chip) {
    if (CPU_CHIPS.indexOf(chip) !== -1) return 0;
    if (chip === "nvme") return 1;
    if (GPU_CHIPS.indexOf(chip) !== -1) return 2;
    if (/^nct6|^it87|^asus/.test(chip)) return 3;
    return 5;
}

function defaultSensorName(chip, prefix, index) {
    if (prefix === "temp") {
        if (chip === "k10temp" || chip === "zenpower") {
            if (index === 1) return "Tctl";
            if (index === 2) return "Tdie";
            if (index === 3) return "Tccd1";
        }
        if (chip === "coretemp" && index === 1)
            return "Package id 0";
        if (chip === "nvme") {
            if (index === 1) return "Composite";
            return "Sensor " + (index - 1);
        }
        return "Temp " + index;
    }
    if (prefix === "fan")
        return "Fan " + index;
    if (prefix === "pwm")
        return "PWM " + index;
    if (prefix === "power")
        return "Power " + index;
    if (prefix === "curr")
        return "Current " + index;
    if (prefix === "in") {
        if (/^nct/.test(chip)) {
            if (index <= 7) return "VIN" + index;
            if (index === 8) return "VCC";
            if (index === 9) return "VTT";
        }
        return "IN " + index;
    }
    return prefix + index;
}

function SensorMonitorDesklet(metadata, desklet_id) {
    this._init(metadata, desklet_id);
}

SensorMonitorDesklet.prototype = {
    __proto__: Desklet.Desklet.prototype,

    _init: function(metadata, desklet_id) {
        Desklet.Desklet.prototype._init.call(this, metadata, desklet_id);

        this.metadata = metadata;
        this.desklet_id = desklet_id;

        this._timeoutId = 0;
        this._fanMax = {};
        this._cpuPrev = null;
        this._cpuUsage = 0;
        this._cpuCores = {};
        this._metrics = {};
        this._specs = [];
        this._specMap = {};
        this._rowWidgets = [];
        this._contentWidth = 280;
        this._nvidiaPresent = false;
        this._nvidiaMetrics = {};
        this._raplPresent = false;
        this._raplZone = null;
        this._peakValues = {};

        this.settings = new Settings.DeskletSettings(this, this.metadata.uuid, this.desklet_id);

        this.settings.bindProperty(Settings.BindingDirection.IN,
            "theme", "theme", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "show-title", "show_title", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "title-text", "title_text", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "width", "width", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "font-size", "font_size", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "title-font-size", "title_font_size", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "row-spacing", "row_spacing", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "show-bars", "show_bars", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "bar-height", "bar_height", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "temp-unit", "temp_unit", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "update-interval", "update_interval", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "sensors", "sensor_rows", this._onSensorsChanged, null);

        this._addRescanMenuItem();

        this._refreshAvailableSensors();
        this._ensureSensorConfig();
        this._primeCpuSample();
        this._rebuild();
    },

    _addRescanMenuItem: function() {
        let item = new PopupMenu.PopupMenuItem("Rescan sensors");
        item.connect("activate", Lang.bind(this, this._onRescanSensors));
        this._menu.addMenuItem(item);
    },

    _onSettingsChanged: function() {
        this._rebuild();
    },

    _onSensorsChanged: function() {
        this._rebuild();
    },

    _onRescanSensors: function() {
        this._refreshAvailableSensors();

        let current = Array.isArray(this.sensor_rows) ? this.sensor_rows : [];
        let rows = [];
        let known = {};
        for (let i = 0; i < current.length; i++) {
            let row = current[i];
            if (!row || !row.sensor) continue;
            rows.push({
                enabled: !!row.enabled,
                label: row.label || "",
                sensor: row.sensor
            });
            known[row.sensor] = true;
        }

        let added = 0;
        for (let i = 0; i < this._specs.length; i++) {
            let spec = this._specs[i];
            if (!known[spec.id]) {
                rows.push({ enabled: false, label: spec.label, sensor: spec.id });
                added++;
            }
        }

        if (added > 0 || rows.length !== current.length)
            this.settings.setValue("sensors", rows);

        this._rebuild();
    },

    _rebuild: function() {
        if (this._timeoutId) {
            Mainloop.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }

        this._buildUI();
        this._updateReadings();
        this._restartTimer();
    },

    _restartTimer: function() {
        if (this._timeoutId) {
            Mainloop.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
        let interval = parseInt(this.update_interval, 10);
        if (!isFinite(interval) || interval < 250) interval = 1000;
        this._timeoutId = Mainloop.timeout_add(interval, Lang.bind(this, this._onTick));
    },

    _onTick: function() {
        this._updateReadings();
        return true;
    },

    // ------------------------------------------------------------------
    // Sensor discovery
    // ------------------------------------------------------------------

    _refreshAvailableSensors: function() {
        this._specs = [];
        this._specMap = {};

        let builtins = this._detectBuiltins();
        for (let i = 0; i < builtins.length; i++)
            this._specs.push(builtins[i]);

        let rapl = this._detectRapl();
        for (let i = 0; i < rapl.length; i++)
            this._specs.push(rapl[i]);

        let hwmon = this._detectHwmon();
        for (let i = 0; i < hwmon.length; i++)
            this._specs.push(hwmon[i]);

        let nvidia = this._detectNvidia();
        for (let i = 0; i < nvidia.length; i++)
            this._specs.push(nvidia[i]);

        for (let i = 0; i < this._specs.length; i++)
            this._specMap[this._specs[i].id] = this._specs[i];
    },

    _detectBuiltins: function() {
        let specs = [];

        specs.push({
            id: "cpu:usage",
            label: "CPU Usage",
            kind: "percent",
            source: "cpu"
        });

        let cores = this._getCpuCoreCount();
        for (let i = 0; i < cores; i++) {
            specs.push({
                id: "cpu:core:" + i,
                label: "Core " + i,
                kind: "percent",
                source: "cpu-core",
                core: i
            });
        }

        specs.push({
            id: "mem:usage",
            label: "Memory Usage",
            kind: "percent",
            source: "mem"
        });

        let memInfo = this._readMemInfo();
        if (memInfo.swapTotal > 0) {
            specs.push({
                id: "swap:usage",
                label: "Swap Usage",
                kind: "percent",
                source: "swap"
            });
        }

        let root = this._getRootFs();
        if (root && root.size > 0) {
            specs.push({
                id: "disk:/",
                label: "Disk / Usage",
                kind: "percent",
                source: "disk"
            });
        }

        return specs;
    },

    _detectRapl: function() {
        let specs = [];
        this._raplPresent = false;
        this._raplZone = null;

        let zones = [];
        let names = listDirectory("/sys/class/powercap", true);
        for (let i = 0; i < names.length; i++) {
            let dirPath = "/sys/class/powercap/" + names[i];
            if (!GLib.file_test(dirPath + "/energy_uj", GLib.FileTest.EXISTS))
                continue;
            let zoneName = readTextFile(dirPath + "/name") || names[i];
            zones.push({
                id: names[i],
                name: zoneName,
                dirPath: dirPath,
                path: dirPath + "/energy_uj"
            });
        }
        if (zones.length === 0)
            return specs;

        // Prefer the package domain so sub-domains are not counted twice.
        let selected = null;
        for (let i = 0; i < zones.length; i++) {
            if (/^package/.test(zones[i].name)) {
                selected = zones[i];
                break;
            }
        }
        if (!selected)
            selected = zones[0];

        let maxRange = parseFloat(readTextFile(selected.dirPath + "/max_energy_range_uj"));
        if (!isFinite(maxRange) || maxRange <= 0)
            maxRange = 0;

        let zone = {
            path: selected.path,
            maxRange: maxRange,
            prevEnergy: null,
            prevTime: 0,
            power: null
        };
        let initial = parseFloat(readTextFile(selected.path));
        if (isFinite(initial)) {
            zone.prevEnergy = initial;
            zone.prevTime = GLib.get_monotonic_time();
        }
        this._raplZone = zone;
        this._raplPresent = true;

        specs.push({
            id: "rapl:" + selected.name + ":power",
            label: "CPU Package Power",
            kind: "power",
            rapl: true,
            max: 200
        });
        return specs;
    },

    _updateRapl: function() {
        let zone = this._raplZone;
        if (!zone) return;

        let energy = parseFloat(readTextFile(zone.path));
        if (!isFinite(energy)) return;

        let now = GLib.get_monotonic_time();
        if (zone.prevEnergy !== null && zone.prevTime > 0) {
            let delta = energy - zone.prevEnergy;
            if (delta < 0 && zone.maxRange > 0)
                delta += zone.maxRange;
            let dt = (now - zone.prevTime) / 1000000;
            if (dt > 0 && delta >= 0)
                zone.power = delta / 1000000 / dt;
        }
        zone.prevEnergy = energy;
        zone.prevTime = now;
    },

    _detectHwmon: function() {
        let specs = [];
        let seen = {};

        let dirs = [];
        let names = listDirectory("/sys/class/hwmon", true);
        for (let i = 0; i < names.length; i++) {
            if (/^hwmon\d+$/.test(names[i]))
                dirs.push("/sys/class/hwmon/" + names[i]);
        }

        let self = this;
        dirs.sort(function(a, b) {
            let ca = readTextFile(a + "/name") || "";
            let cb = readTextFile(b + "/name") || "";
            return chipPriority(ca) - chipPriority(cb);
        });

        for (let d = 0; d < dirs.length; d++) {
            let dirPath = dirs[d];
            let chip = readTextFile(dirPath + "/name");
            if (!chip) continue;

            let files = listDirectory(dirPath, false);
            let indices = { temp: [], fan: [], pwm: [], power: [], curr: [], in: [] };

            for (let f = 0; f < files.length; f++) {
                let match = files[f].match(/^(temp|fan|in|power|curr|pwm)(\d+)(_input)?$/);
                if (!match) continue;

                let prefix = match[1];
                let index = parseInt(match[2], 10);
                let expected = prefix === "pwm" ? "pwm" + index : prefix + index + "_input";
                if (files[f] !== expected) continue;
                if (indices[prefix].indexOf(index) === -1)
                    indices[prefix].push(index);
            }

            let prefixes = ["temp", "fan", "pwm", "power", "curr", "in"];
            for (let p = 0; p < prefixes.length; p++) {
                let prefix = prefixes[p];
                indices[prefix].sort(function(a, b) { return a - b; });
                for (let k = 0; k < indices[prefix].length; k++) {
                    let spec = self._makeHwmonSpec(chip, dirPath, prefix, indices[prefix][k], seen);
                    // Skip obviously unreadable entries
                    if (spec)
                        specs.push(spec);
                }
            }
        }

        return specs;
    },

    _makeHwmonSpec: function(chip, dirPath, prefix, index, seen) {
        let kindMap = {
            temp: "temp",
            fan: "fan",
            pwm: "percent",
            power: "power",
            curr: "current",
            in: "voltage"
        };

        let baseId = "hwmon:" + chip + ":" + prefix + index;
        let id = baseId;
        let suffix = 2;
        while (seen[id]) {
            id = baseId + "#" + suffix;
            suffix++;
        }
        seen[id] = true;

        let rawLabel = null;
        if (prefix !== "pwm")
            rawLabel = readTextFile(dirPath + "/" + prefix + index + "_label");
        else
            rawLabel = readTextFile(dirPath + "/pwm" + index + "_label");

        let sensorName = rawLabel || defaultSensorName(chip, prefix, index);
        let spec = {
            id: id,
            chip: chip,
            kind: kindMap[prefix],
            prefix: prefix,
            index: index,
            label: friendlyChipName(chip) + " " + sensorName,
            path: dirPath + "/" + (prefix === "pwm" ? "pwm" + index : prefix + index + "_input")
        };

        if (prefix === "temp") {
            let maxC = parseFloat(readTextFile(dirPath + "/temp" + index + "_max")) / 1000;
            let critC = parseFloat(readTextFile(dirPath + "/temp" + index + "_crit")) / 1000;
            if (isFinite(maxC) && maxC > 0 && maxC <= 150) spec.max = maxC;
            if (isFinite(critC) && critC > 0 && critC <= 150) spec.crit = critC;
            spec.limit = spec.crit || spec.max || 100;
        } else if (prefix === "in") {
            let maxV = parseFloat(readTextFile(dirPath + "/in" + index + "_max")) / 1000;
            if (isFinite(maxV) && maxV > 0 && maxV <= 30) spec.max = maxV;
        } else if (prefix === "power") {
            let maxW = parseFloat(readTextFile(dirPath + "/power" + index + "_max")) / 1000000;
            if (isFinite(maxW) && maxW > 0 && maxW <= 2000) spec.max = maxW;
        } else if (prefix === "curr") {
            let maxA = parseFloat(readTextFile(dirPath + "/curr" + index + "_max")) / 1000;
            if (isFinite(maxA) && maxA > 0 && maxA <= 50) spec.max = maxA;
        }

        return spec;
    },

    _queryNvidia: function() {
        if (!GLib.find_program_in_path("nvidia-smi")) return [];

        let fields = "index,name,temperature.gpu,utilization.gpu,utilization.memory," +
            "memory.used,memory.total,fan.speed,power.draw,power.limit";
        let text = this._runNvidiaQuery(fields);
        if (!text) {
            fields = "index,name,temperature.gpu,utilization.gpu,utilization.memory," +
                "memory.used,memory.total";
            text = this._runNvidiaQuery(fields);
        }
        if (!text) return [];

        let metrics = {};
        let gpus = [];
        let lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i].trim();
            if (!line) continue;
            let parts = line.split(",");
            if (parts.length < 7) continue;

            let index = parseInt(parts[0].trim(), 10);
            if (!isFinite(index)) continue;

            let toNumber = function(textValue) {
                let number = parseFloat(textValue);
                return isFinite(number) ? number : null;
            };

            let used = toNumber(parts[5]);
            let total = toNumber(parts[6]);
            let gpu = {
                index: index,
                name: parts[1].trim() || ("GPU " + index),
                temp: toNumber(parts[2]),
                usage: toNumber(parts[3]),
                utilmem: toNumber(parts[4]),
                memUsed: used,
                memTotal: total,
                memusage: (used !== null && total !== null && total > 0) ? used / total * 100 : null,
                fan: parts.length > 7 ? toNumber(parts[7]) : null,
                power: parts.length > 8 ? toNumber(parts[8]) : null,
                powerLimit: parts.length > 9 ? toNumber(parts[9]) : null
            };
            metrics[index] = gpu;
            gpus.push(gpu);
        }

        if (gpus.length > 0)
            this._nvidiaMetrics = metrics;

        return gpus;
    },

    _runNvidiaQuery: function(fields) {
        let command = "nvidia-smi --query-gpu=" + fields + " --format=csv,noheader,nounits";
        try {
            let result = GLib.spawn_command_line_sync(command);
            if (!result || !result[0]) return "";
            return decodeText(result[1]).trim();
        } catch (e) {
            return "";
        }
    },

    _detectNvidia: function() {
        let specs = [];
        let gpus = this._queryNvidia();
        this._nvidiaPresent = gpus.length > 0;
        if (!this._nvidiaPresent) return specs;

        let multiple = gpus.length > 1;
        for (let i = 0; i < gpus.length; i++) {
            let gpu = gpus[i];
            let prefix = multiple ? "GPU " + gpu.index : "GPU";
            let base = "nvidia:" + gpu.index + ":";

            if (gpu.temp !== null) {
                specs.push({
                    id: base + "temp",
                    label: prefix + " Temp",
                    kind: "temp",
                    nvidia: "temp",
                    gpu: gpu.index,
                    limit: 90,
                    crit: 90
                });
            }
            if (gpu.usage !== null) {
                specs.push({
                    id: base + "usage",
                    label: prefix + " Usage",
                    kind: "percent",
                    nvidia: "usage",
                    gpu: gpu.index
                });
            }
            if (gpu.memusage !== null) {
                specs.push({
                    id: base + "memusage",
                    label: prefix + " Memory",
                    kind: "percent",
                    nvidia: "memusage",
                    gpu: gpu.index
                });
            }
            if (gpu.fan !== null) {
                specs.push({
                    id: base + "fan",
                    label: prefix + " Fan",
                    kind: "percent",
                    nvidia: "fan",
                    gpu: gpu.index
                });
            }
            if (gpu.power !== null) {
                specs.push({
                    id: base + "power",
                    label: prefix + " Power",
                    kind: "power",
                    nvidia: "power",
                    gpu: gpu.index,
                    max: gpu.powerLimit || 200
                });
            }
        }
        return specs;
    },

    _defaultEnabled: function(spec) {
        if (spec.source) {
            return spec.id === "cpu:usage" || spec.id === "mem:usage";
        }
        if (spec.nvidia) {
            if (spec.nvidia === "temp" || spec.nvidia === "usage" || spec.nvidia === "memusage")
                return true;
            if (spec.nvidia === "fan") {
                let gpu = this._nvidiaMetrics[spec.gpu];
                return !!(gpu && gpu.fan !== null && gpu.fan > 0);
            }
            return false;
        }
        if (spec.kind === "temp") {
            if (CPU_CHIPS.indexOf(spec.chip) !== -1 && spec.index === 1) return true;
            if (spec.chip === "nvme" && spec.index === 1) return true;
            if (GPU_CHIPS.indexOf(spec.chip) !== -1 && spec.index === 1) return true;
            return false;
        }
        if (spec.kind === "fan") {
            let rpm = parseFloat(readTextFile(spec.path));
            return isFinite(rpm) && rpm > 0;
        }
        return false;
    },

    _ensureSensorConfig: function() {
        let rows = Array.isArray(this.sensor_rows) ? this.sensor_rows.slice() : [];
        if (rows.length > 0) {
            let known = {};
            for (let i = 0; i < rows.length; i++) {
                if (rows[i] && rows[i].sensor)
                    known[rows[i].sensor] = true;
            }
            let added = 0;
            for (let i = 0; i < this._specs.length; i++) {
                let spec = this._specs[i];
                if (!known[spec.id]) {
                    rows.push({
                        enabled: false,
                        label: spec.label,
                        sensor: spec.id
                    });
                    added++;
                }
            }
            if (added > 0)
                this.settings.setValue("sensors", rows);
            return;
        }

        let defaults = [];
        for (let i = 0; i < this._specs.length; i++) {
            let spec = this._specs[i];
            defaults.push({
                enabled: this._defaultEnabled(spec),
                label: spec.label,
                sensor: spec.id
            });
        }
        this.settings.setValue("sensors", defaults);
    },

    // ------------------------------------------------------------------
    // Reading values
    // ------------------------------------------------------------------

    _getCpuCoreCount: function() {
        let text = readTextFile("/proc/stat") || "";
        let lines = text.split("\n");
        let count = 0;
        for (let i = 0; i < lines.length; i++) {
            if (/^cpu\d+\s/.test(lines[i]))
                count++;
        }
        return count;
    },

    _readCpuSample: function() {
        let text = readTextFile("/proc/stat");
        if (!text) return null;

        let sample = { total: 0, idle: 0, cores: {} };
        let lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            let match = lines[i].match(/^(cpu\d*)\s+(.*)$/);
            if (!match) continue;

            let parts = match[2].trim().split(/\s+/);
            if (parts.length < 4) continue;

            let nums = [];
            for (let p = 0; p < parts.length; p++)
                nums.push(parseFloat(parts[p]) || 0);

            let idle = (nums[3] || 0) + (nums[4] || 0);
            let total = 0;
            let count = Math.min(nums.length, 8);
            for (let n = 0; n < count; n++)
                total += nums[n];

            if (match[1] === "cpu") {
                sample.total = total;
                sample.idle = idle;
            } else {
                let core = parseInt(match[1].substring(3), 10);
                if (isFinite(core))
                    sample.cores[core] = { total: total, idle: idle };
            }
        }
        return sample;
    },

    _primeCpuSample: function() {
        this._cpuPrev = this._readCpuSample();
        this._cpuUsage = 0;
        this._cpuCores = {};
        if (this._cpuPrev) {
            for (let core in this._cpuPrev.cores)
                this._cpuCores[core] = 0;
        }
    },

    _updateCpuMetrics: function() {
        let current = this._readCpuSample();
        if (!current) return;

        let previous = this._cpuPrev;
        if (previous) {
            let dTotal = current.total - previous.total;
            let dIdle = current.idle - previous.idle;
            if (dTotal > 0)
                this._cpuUsage = clamp(100 * (dTotal - dIdle) / dTotal, 0, 100);

            for (let core in current.cores) {
                let cur = current.cores[core];
                let prev = previous.cores[core];
                if (!cur || !prev) continue;
                let cTotal = cur.total - prev.total;
                let cIdle = cur.idle - prev.idle;
                if (cTotal > 0)
                    this._cpuCores[core] = clamp(100 * (cTotal - cIdle) / cTotal, 0, 100);
            }
        }
        this._cpuPrev = current;
    },

    _readMemInfo: function() {
        let info = {
            total: 0,
            available: 0,
            swapTotal: 0,
            swapFree: 0
        };

        let text = readTextFile("/proc/meminfo") || "";
        let lines = text.split("\n");
        let free = 0, buffers = 0, cached = 0;

        for (let i = 0; i < lines.length; i++) {
            let match = lines[i].match(/^(\w+):\s+(\d+)/);
            if (!match) continue;
            let value = parseInt(match[2], 10) || 0;
            switch (match[1]) {
                case "MemTotal": info.total = value; break;
                case "MemAvailable": info.available = value; break;
                case "MemFree": free = value; break;
                case "Buffers": buffers = value; break;
                case "Cached": cached = value; break;
                case "SwapTotal": info.swapTotal = value; break;
                case "SwapFree": info.swapFree = value; break;
            }
        }

        if (!info.available)
            info.available = free + buffers + cached;

        return info;
    },

    _getRootFs: function() {
        try {
            let file = Gio.File.new_for_path("/");
            let info = file.query_filesystem_info("filesystem::size,filesystem::free", null);
            return {
                size: info.get_attribute_uint64("filesystem::size"),
                free: info.get_attribute_uint64("filesystem::free")
            };
        } catch (e) {
            return null;
        }
    },

    _updateSystemMetrics: function() {
        let mem = this._readMemInfo();
        this._metrics.cpu = this._cpuUsage;
        this._metrics.cpuCores = this._cpuCores;
        this._metrics.mem = mem.total > 0 ? (mem.total - mem.available) / mem.total * 100 : null;
        this._metrics.swap = mem.swapTotal > 0 ? (mem.swapTotal - mem.swapFree) / mem.swapTotal * 100 : null;

        let root = this._getRootFs();
        this._metrics.disk = root && root.size > 0 ? (root.size - root.free) / root.size * 100 : null;
    },

    _readHwmonValue: function(spec) {
        let raw = parseFloat(readTextFile(spec.path));
        if (!isFinite(raw)) return null;

        if (spec.prefix === "pwm")
            return clamp(raw / 255 * 100, 0, 100);

        switch (spec.kind) {
            case "temp": return raw / 1000;
            case "fan": return raw;
            case "voltage": return raw / 1000;
            case "power": return raw / 1000000;
            case "current": return raw / 1000;
        }
        return raw;
    },

    _formatValue: function(spec, value) {
        switch (spec.kind) {
            case "percent":
                return Math.round(value) + "%";
            case "temp": {
                if (this.temp_unit === "C")
                    return value.toFixed(1) + "\u00b0C";
                return (value * 9 / 5 + 32).toFixed(1) + "\u00b0F";
            }
            case "fan":
                return Math.round(value) + " RPM";
            case "voltage": {
                if (Math.abs(value) < 1)
                    return Math.round(value * 1000) + " mV";
                return value.toFixed(2) + " V";
            }
            case "power": {
                if (value < 1)
                    return Math.round(value * 1000) + " mW";
                if (value < 100)
                    return value.toFixed(1) + " W";
                return Math.round(value) + " W";
            }
            case "current": {
                if (Math.abs(value) < 1)
                    return Math.round(value * 1000) + " mA";
                return value.toFixed(2) + " A";
            }
            default:
                return String(value);
        }
    },

    _computeValueReading: function(spec, value) {
        let fraction = 0;
        let status = "normal";

        switch (spec.kind) {
            case "percent": {
                fraction = clamp(value / 100, 0, 1);
                if (spec.prefix === "pwm" || spec.nvidia === "fan")
                    status = "normal";
                else
                    status = fraction >= 0.9 ? "crit" : (fraction >= 0.75 ? "warn" : "normal");
                break;
            }
            case "temp": {
                let celsius = value;
                let limit = spec.limit || 100;
                fraction = clamp(celsius / limit, 0, 1);
                if (spec.crit && celsius >= spec.crit * 0.95)
                    status = "crit";
                else if (fraction >= 0.88)
                    status = "crit";
                else if (fraction >= 0.68)
                    status = "warn";
                else
                    status = "good";
                break;
            }
            case "fan": {
                let maxSeen = Math.max(this._fanMax[spec.id] || 0, value);
                this._fanMax[spec.id] = maxSeen;
                fraction = clamp(value / Math.max(3000, maxSeen), 0, 1);
                status = "normal";
                break;
            }
            case "voltage": {
                let limit = spec.max || 3.3;
                fraction = clamp(Math.abs(value) / limit, 0, 1);
                status = "normal";
                break;
            }
            case "power": {
                let limit = spec.max || 200;
                fraction = clamp(value / limit, 0, 1);
                status = fraction >= 0.9 ? "crit" : (fraction >= 0.75 ? "warn" : "normal");
                break;
            }
            case "current": {
                let limit = spec.max || 5;
                fraction = clamp(value / limit, 0, 1);
                status = fraction >= 0.9 ? "crit" : (fraction >= 0.75 ? "warn" : "normal");
                break;
            }
        }

        let peak = this._peakValues[spec.id];
        if (peak === undefined || value > peak) {
            peak = value;
            this._peakValues[spec.id] = peak;
        }

        return {
            current: this._formatValue(spec, value),
            high: this._formatValue(spec, peak),
            fraction: fraction,
            status: status
        };
    },

    _computeReading: function(spec) {
        let missing = { current: "\u2014", high: "\u2014", fraction: 0, status: "muted" };

        if (spec.source) {
            let value = null;
            switch (spec.source) {
                case "cpu": value = this._metrics.cpu; break;
                case "cpu-core":
                    value = this._metrics.cpuCores ? this._metrics.cpuCores[spec.core] : null;
                    break;
                case "mem": value = this._metrics.mem; break;
                case "swap": value = this._metrics.swap; break;
                case "disk": value = this._metrics.disk; break;
            }
            if (value === null || value === undefined || !isFinite(value))
                return missing;
            return this._computeValueReading(spec, value);
        }

        if (spec.rapl) {
            let zone = this._raplZone;
            if (!zone || zone.power === null || !isFinite(zone.power))
                return missing;
            return this._computeValueReading(spec, zone.power);
        }

        if (spec.nvidia) {
            let gpu = this._nvidiaMetrics[spec.gpu];
            if (!gpu) return missing;

            let value = null;
            switch (spec.nvidia) {
                case "temp": value = gpu.temp; break;
                case "usage": value = gpu.usage; break;
                case "memusage": value = gpu.memusage; break;
                case "fan": value = gpu.fan; break;
                case "power": value = gpu.power; break;
            }
            if (value === null || value === undefined || !isFinite(value))
                return missing;
            return this._computeValueReading(spec, value);
        }

        let value = this._readHwmonValue(spec);
        if (value === null)
            return missing;

        return this._computeValueReading(spec, value);
    },

    // ------------------------------------------------------------------
    // UI
    // ------------------------------------------------------------------

    _getColumnWidths: function(width) {
        let fontSize = parseInt(this.font_size, 10);
        if (!isFinite(fontSize) || fontSize < 6) fontSize = 13;

        let gap = 6;
        // Reserve enough room for a value like "12345 RPM" (~10 monospace chars)
        let valueWidth = Math.round(fontSize * 0.7875 * 10);
        let maxValueWidthArea = width - 40 - gap * 2;
        if (valueWidth * 2 > maxValueWidthArea)
            valueWidth = Math.max(20, Math.floor(maxValueWidthArea / 2));

        let nameWidth = Math.max(40, width - valueWidth * 2 - gap * 2);
        return { nameWidth: nameWidth, valueWidth: valueWidth, gap: gap, fontSize: fontSize };
    },

    _addHeaderRow: function(dark, width) {
        let fontSize = parseInt(this.font_size, 10);
        if (!isFinite(fontSize) || fontSize < 6) fontSize = 13;
        let layout = this._getColumnWidths(width);

        let headerClass = dark ? "sensor-monitor-header" : "sensor-monitor-header-light";
        let headerBox = new St.BoxLayout({ vertical: false });
        headerBox.set_style("margin-bottom: 4px;");

        let nameHeader = new St.Label({ text: "Name", style_class: headerClass });
        nameHeader.set_style("font-size: " + fontSize + "pt; width: " + layout.nameWidth +
            "px; margin-right: " + layout.gap + "px;");

        let currentHeader = new St.Label({ text: "Current", style_class: headerClass });
        currentHeader.set_style("font-size: " + fontSize + "pt; width: " + layout.valueWidth +
            "px; text-align: right; margin-right: " + layout.gap + "px;");

        let highHeader = new St.Label({ text: "High", style_class: headerClass });
        highHeader.set_style("font-size: " + fontSize + "pt; width: " + layout.valueWidth +
            "px; text-align: right;");

        headerBox.add_actor(nameHeader);
        headerBox.add_actor(currentHeader);
        headerBox.add_actor(highHeader);
        this.window.add_actor(headerBox);
    },

    _buildUI: function() {
        let dark = this.theme !== "light";
        let width = parseInt(this.width, 10);
        if (!isFinite(width) || width < 120) width = 280;
        this._contentWidth = width;

        let containerClass = dark ? "sensor-monitor-container" : "sensor-monitor-container-light";
        this.window = new St.BoxLayout({
            vertical: true,
            style_class: containerClass
        });
        this.window.set_style("width: " + width + "px;");

        if (this.show_title) {
            let title = new St.Label({
                text: this.title_text || "Sensors",
                style_class: dark ? "sensor-monitor-title" : "sensor-monitor-title-light"
            });
            title.set_style("font-size: " + this.title_font_size + "pt; width: " + width +
                "px; text-align: center;");
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            this.window.add_actor(title);
        }

        this._rowWidgets = [];
        let rows = Array.isArray(this.sensor_rows) ? this.sensor_rows : [];
        let visible = [];

        for (let i = 0; i < rows.length; i++) {
            let row = rows[i];
            if (!row || !row.enabled) continue;
            let spec = this._specMap[row.sensor];
            if (!spec) continue;
            visible.push({ spec: spec, row: row });
        }

        if (visible.length > 0) {
            this._addHeaderRow(dark, width);
            for (let i = 0; i < visible.length; i++)
                this._addRowWidget(visible[i].spec, visible[i].row, dark, width);
        } else {
            let empty = new St.Label({
                text: "No sensors selected",
                style_class: dark ? "sensor-monitor-empty" : "sensor-monitor-empty-light"
            });
            empty.set_style("font-size: " + this.font_size + "pt; width: " + width + "px; text-align: center;");
            this.window.add_actor(empty);
        }

        this.setContent(this.window);
    },

    _addRowWidget: function(spec, row, dark, width) {
        let layout = this._getColumnWidths(width);
        let fontSize = layout.fontSize;
        let spacing = parseInt(this.row_spacing, 10);
        if (!isFinite(spacing) || spacing < 0) spacing = 10;

        let rowBox = new St.BoxLayout({ vertical: true });
        if (spacing > 0)
            rowBox.set_style("margin-bottom: " + spacing + "px;");

        let top = new St.BoxLayout({ vertical: false });

        let customLabel = row.label ? String(row.label).trim() : "";
        let nameLabel = new St.Label({
            text: customLabel.length > 0 ? customLabel : spec.label,
            style_class: dark ? "sensor-monitor-name" : "sensor-monitor-name-light"
        });
        nameLabel.set_style("font-size: " + fontSize + "pt; width: " + layout.nameWidth +
            "px; margin-right: " + layout.gap + "px;");
        nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        let valueLabel = new St.Label({
            text: "\u2014",
            style_class: dark ? "sensor-monitor-value" : "sensor-monitor-value-light"
        });
        valueLabel.set_style("font-size: " + fontSize + "pt; width: " + layout.valueWidth +
            "px; text-align: right; font-family: monospace; margin-right: " + layout.gap + "px;");
        valueLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        let highLabel = new St.Label({
            text: "\u2014",
            style_class: dark ? "sensor-monitor-value" : "sensor-monitor-value-light"
        });
        highLabel.set_style("font-size: " + fontSize + "pt; width: " + layout.valueWidth +
            "px; text-align: right; font-family: monospace;");
        highLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        top.add_actor(nameLabel);
        top.add_actor(valueLabel);
        top.add_actor(highLabel);
        rowBox.add_actor(top);

        let bar = null;
        if (this.show_bars) {
            let barHeight = parseInt(this.bar_height, 10);
            if (!isFinite(barHeight) || barHeight < 2) barHeight = 8;

            bar = new St.DrawingArea({ style_class: "sensor-monitor-bar" });
            bar.set_width(width);
            bar.set_height(barHeight);
            bar._fraction = 0;
            bar._status = "muted";
            bar.connect("repaint", Lang.bind(this, this._repaintBar));

            let barBox = new St.Bin();
            barBox.set_style("margin-top: 3px;");
            barBox.set_child(bar);
            rowBox.add_actor(barBox);
        }

        this.window.add_actor(rowBox);
        this._rowWidgets.push({
            spec: spec,
            nameLabel: nameLabel,
            valueLabel: valueLabel,
            highLabel: highLabel,
            bar: bar
        });
    },

    _updateReadings: function() {
        this._updateCpuMetrics();
        this._updateSystemMetrics();
        if (this._raplPresent)
            this._updateRapl();
        if (this._nvidiaPresent)
            this._queryNvidia();

        for (let i = 0; i < this._rowWidgets.length; i++) {
            let widget = this._rowWidgets[i];
            let reading = this._computeReading(widget.spec);

            if (widget.valueLabel.get_text() !== reading.current)
                widget.valueLabel.set_text(reading.current);

            if (widget.highLabel && widget.highLabel.get_text() !== reading.high)
                widget.highLabel.set_text(reading.high);

            if (widget.bar) {
                widget.bar._fraction = reading.fraction;
                widget.bar._status = reading.status;
                widget.bar.queue_repaint();
            }
        }
    },

    _getColor: function(status) {
        let dark = this.theme !== "light";
        switch (status) {
            case "muted":
                return dark ? [0.6, 0.65, 0.75, 0.5] : [0.4, 0.45, 0.55, 0.5];
            case "good":
                return dark ? [0.34, 0.91, 0.61, 1] : [0.10, 0.55, 0.32, 1];
            case "warn":
                return dark ? [0.96, 0.77, 0.19, 1] : [0.69, 0.48, 0.0, 1];
            case "crit":
                return dark ? [1.0, 0.36, 0.36, 1] : [0.78, 0.16, 0.16, 1];
            default:
                return dark ? [0.37, 0.51, 0.96, 1] : [0.23, 0.36, 0.75, 1];
        }
    },

    _getTrackColor: function() {
        if (this.theme === "light")
            return [0.0, 0.0, 0.0, 0.13];
        return [1.0, 1.0, 1.0, 0.14];
    },

    _roundedRect: function(cr, x, y, w, h, r) {
        r = Math.min(r, w / 2, h / 2);
        cr.newSubPath();
        cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
        cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
        cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
        cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
        cr.closePath();
    },

    _repaintBar: function(area) {
        let geometry = area.get_surface_size();
        let width = geometry[0];
        let height = geometry[1];
        if (width <= 0 || height <= 0) return;

        let cr = area.get_context();
        if (!cr) return;

        try {
            let radius = height / 2;
            let track = this._getTrackColor();
            this._roundedRect(cr, 0, 0, width, height, radius);
            cr.setSourceRGBA(track[0], track[1], track[2], track[3]);
            cr.fill();

            let fraction = clamp(area._fraction || 0, 0, 1);
            if (fraction > 0) {
                let fillWidth = Math.max(height, width * fraction);
                if (fillWidth > width) fillWidth = width;
                let color = this._getColor(area._status);
                this._roundedRect(cr, 0, 0, fillWidth, height, Math.min(radius, fillWidth / 2));
                cr.setSourceRGBA(color[0], color[1], color[2], color[3]);
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    },

    on_desklet_removed: function() {
        if (this._timeoutId) {
            Mainloop.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
    }
};

function main(metadata, desklet_id) {
    return new SensorMonitorDesklet(metadata, desklet_id);
}
