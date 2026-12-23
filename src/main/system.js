// CPU, memory and GPU readings for the sidebar's system monitor, and whether a local
// model is loaded (which is when the GPU is worth showing).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { programOf } = require("./procinfo");

const IS_MAC = process.platform === "darwin";
const MIB = 1 << 20;

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 4000, maxBuffer: 8 << 20 }, (err, out) => resolve(err ? "" : out));
});
const readNum = (f) => {
  try {
    const n = parseFloat(fs.readFileSync(f, "utf8"));
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
};
const list = (d) => {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
};

// ---------------------------------------------------------------- local models
const MODEL_PROGRAMS = {
  "llama-server": "llama.cpp", "llama-cli": "llama.cpp", llamafile: "llamafile", ollama_llama_server: "Ollama",
  vllm: "vLLM", koboldcpp: "KoboldCpp", "text-generation-launcher": "TGI", "mlx_lm.server": "MLX", "mlx_lm.generate": "MLX",
};
const MODEL_MODULES = [[/^vllm\b/, "vLLM"], [/^mlx_(lm|vlm)\b/, "MLX"], [/^llama_cpp\b/, "llama.cpp"]];

/** The local-model runtime a command line is, or null. An idle server (`ollama serve`
 * or the LM Studio window) has no model loaded and doesn't count. */
function modelRuntime(args) {
  const [name, ...rest] = programOf(args);
  if (!name) return null;
  // its worker script, run by LM Studio's own node (possibly after node's options)
  if (/^(node|llmworker\.js)$/.test(name) && /^\S*lm-?studio\S*\s+(-\S+\s+)*\S*llmworker\.js(\s|$)/i.test(args)) return "LM Studio";
  if (name === "ollama") return rest[0] === "runner" ? "Ollama" : null;
  if (/^python[\d.]*$/i.test(name) && rest[0] === "-m") return MODEL_MODULES.find(([re]) => re.test(rest[1] || ""))?.[1] || null;
  return MODEL_PROGRAMS[name.replace(/\.(py|exe)$/, "")] || null;
}

function localModels(table) {
  const found = new Set();
  for (const p of table.procs.values()) {
    const m = modelRuntime(p.args);
    if (m) found.add(m);
  }
  return [...found].sort();
}

// ---------------------------------------------------------------- parsers
/** Busy fraction per core between two os.cpus() readings. */
function coreLoads(before, after) {
  return after.map((c, i) => {
    const sum = (t) => Object.values(t).reduce((a, b) => a + b, 0);
    const old = before[i]?.times;
    const total = old ? sum(c.times) - sum(old) : 0;
    return total > 0 ? Math.max(0, Math.min(1, 1 - (c.times.idle - old.idle) / total)) : 0;
  });
}

/** `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu` */
function parseNvidia(text) {
  return text.split("\n").map((l) => l.split(",").map((x) => x.trim())).filter((f) => f.length === 5).map(([name, ...f]) => {
    const [load, used, total, temp] = f.map((x) => (/^[\d.]+$/.test(x) ? Number(x) : null));
    return {
      name: name.replace(/^NVIDIA /, ""), load: load === null ? null : load / 100,
      memUsed: used === null ? null : used * MIB, memTotal: total === null ? null : total * MIB, temp,
    };
  });
}

/** macOS: `ioreg -r -d 1 -w 0 -c IOAccelerator`. Memory is shared, so has no total. */
function parseIoreg(text) {
  return text.split(/^\+-o /m).slice(1).map((t) => {
    const num = (re) => (t.match(re) ? Number(t.match(re)[1]) : null);
    const load = num(/"Device Utilization %"=(\d+)/);
    return {
      name: t.match(/"model" = "([^"]+)"/)?.[1] || "GPU", load: load === null ? null : load / 100,
      memUsed: num(/"In use system memory"=(\d+)/), memTotal: null, temp: null,
    };
  }).filter((g) => g.load !== null);
}

/** macOS: memory in use the way Activity Monitor counts it, from `vm_stat`. */
function parseVmStat(text) {
  const page = Number(text.match(/page size of (\d+)/)?.[1]);
  const n = (label) => Number(text.match(new RegExp(`${label}:\\s+(\\d+)`))?.[1] || 0);
  if (!page) return null;
  return (Math.max(0, n("Anonymous pages") - n("Pages purgeable")) + n("Pages wired down") + n("Pages occupied by compressor")) * page;
}

/** Linux: cards whose driver reports how busy they are (amdgpu). */
function sysfsGpus(root = "/sys/class/drm") {
  const out = [];
  for (const card of list(root).filter((c) => /^card\d+$/.test(c))) {
    const dev = path.join(root, card, "device");
    const load = readNum(path.join(dev, "gpu_busy_percent"));
    if (load === null) continue;
    const hw = path.join(dev, "hwmon");
    const temp = list(hw).map((h) => readNum(path.join(hw, h, "temp1_input"))).find((t) => t !== null);
    out.push({
      name: "AMD GPU", load: load / 100, temp: temp === undefined ? null : temp / 1000,
      memUsed: readNum(path.join(dev, "mem_info_vram_used")), memTotal: readNum(path.join(dev, "mem_info_vram_total")),
    });
  }
  return out;
}

/** Linux: the file with the processor's temperature, or null. */
function cpuTempFile(root = "/sys/class/hwmon") {
  for (const h of list(root)) {
    try {
      const name = fs.readFileSync(path.join(root, h, "name"), "utf8").trim();
      if (["k10temp", "coretemp", "zenpower", "cpu_thermal"].includes(name)) return path.join(root, h, "temp1_input");
    } catch {
      /* next */
    }
  }
  return null;
}

/** Real cores, from /proc/cpuinfo (threads of one core share its ids); null if it doesn't say. */
function realCores(cpuinfo) {
  const seen = new Set();
  for (const block of cpuinfo.split(/\n\s*\n/)) {
    const core = block.match(/^core id\s*:\s*(\d+)/m);
    if (core) seen.add(`${block.match(/^physical id\s*:\s*(\d+)/m)?.[1] || 0}/${core[1]}`);
  }
  return seen.size || null;
}

function coresHere() {
  try {
    if (IS_MAC) return Number(require("child_process").execFileSync("sysctl", ["-n", "hw.physicalcpu"], { encoding: "utf8" })) || null;
    return realCores(fs.readFileSync("/proc/cpuinfo", "utf8"));
  } catch {
    return null;
  }
}

/** Linux: whether every NVIDIA card is asleep, as in a laptop on its other card. Asking
 * nvidia-smi would wake it. */
function nvidiaAsleep(root = "/sys/bus/pci/devices") {
  const read = (...p) => {
    try {
      return fs.readFileSync(path.join(root, ...p), "utf8").trim();
    } catch {
      return "";
    }
  };
  const cards = list(root).filter((d) => read(d, "vendor") === "0x10de" && read(d, "class").startsWith("0x03"));
  return cards.length > 0 && cards.every((d) => read(d, "power", "runtime_status") === "suspended");
}

// ---------------------------------------------------------------- sampling
const NAP_MS = 20_000; // between looks at an idle card in a laptop, so that it can fall asleep

class SystemMonitor {
  constructor({ nvidiaSmi = null } = {}) {
    this.nvidiaSmi = nvidiaSmi;
    this.nvidiaRetry = 0;
    this.nvidia = []; // as last read
    this.laptop = !IS_MAC && list("/sys/class/power_supply").some((n) => /^BAT/.test(n));
    this.last = os.cpus();
    this.real = coresHere();
    this.tempFile = IS_MAC ? null : cpuTempFile();
  }

  async gpus() {
    if (IS_MAC) return parseIoreg(await run("ioreg", ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"]));
    const out = sysfsGpus();
    if (this.nvidiaSmi && this.laptop && nvidiaAsleep()) {
      this.nvidia = this.nvidia.map((g) => ({ ...g, load: 0, temp: null }));
      this.nvidiaRetry = 0;
    } else if (this.nvidiaSmi && Date.now() > this.nvidiaRetry) {
      const found = parseNvidia(await run(this.nvidiaSmi,
        ["--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits"]));
      // installed without a card or driver: don't start it every time
      if (!found.length) this.nvidiaRetry = Date.now() + 60_000;
      else if (this.laptop && found.every((g) => !g.load)) this.nvidiaRetry = Date.now() + NAP_MS;
      this.nvidia = found;
    }
    return [...this.nvidia, ...out];
  }

  /** gpu: also read the GPUs (otherwise gpus is null). */
  async sample({ gpu = false } = {}) {
    const now = os.cpus();
    const cores = coreLoads(this.last, now);
    this.last = now;
    const total = os.totalmem();
    const [gpus, macUsed] = await Promise.all([gpu ? this.gpus() : null, IS_MAC ? run("vm_stat", []).then(parseVmStat) : null]);
    const temp = this.tempFile ? readNum(this.tempFile) : null;
    return {
      cpu: {
        model: now[0]?.model.trim() || "CPU", real: this.real, cores, load: cores.reduce((a, b) => a + b, 0) / (cores.length || 1),
        temp: temp === null ? null : temp / 1000,
      },
      mem: { used: macUsed ?? total - os.freemem(), total },
      gpus,
    };
  }
}

module.exports = { SystemMonitor, modelRuntime, localModels, coreLoads, realCores, parseNvidia, parseIoreg, parseVmStat, sysfsGpus, nvidiaAsleep };
