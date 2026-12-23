const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const s = require("../src/main/system");

test("a loaded local model is found; idle servers and lookalikes aren't", () => {
  const is = (args, want) => assert.equal(s.modelRuntime(args), want, args);
  is("/usr/local/bin/ollama serve", null);
  is("/usr/local/bin/ollama runner --model /x/blobs/sha256-1 --port 4000", "Ollama");
  is("./llama-server -m qwen.gguf", "llama.cpp");
  is("python3 -m vllm.entrypoints.openai.api_server --model x", "vLLM");
  is("/venv/bin/python3.12 /venv/bin/vllm serve x", "vLLM");
  is("python -m mlx_lm.server --model x", "MLX");
  is("vim llama-server.md", null);
  is("/home/u/.lmstudio/.internal/utils/node --max-old-space-size=8192 /home/u/.lmstudio/lib/llmworker.js", "LM Studio");
  is("/home/u/.lmstudio/.internal/utils/node /home/u/.lmstudio/lib/llmworker.js", "LM Studio");
  is("/bin/bash -c echo lmstudio llmworker.js", null);
  is("grep ollama runner", null);
  is("python3 -m http.server", null);
});

test("core loads come from the change between readings", () => {
  const c = (user, idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
  assert.deepEqual(s.coreLoads([c(100, 100), c(0, 0)], [c(175, 125), c(0, 0)]), [0.75, 0]);
});

test("nvidia-smi, with a field the card doesn't report", () => {
  const [a, b] = s.parseNvidia("NVIDIA GeForce RTX 4090, 62, 8192, 24564, 55\nTesla K80, [N/A], 10, 100, 40\n");
  assert.deepEqual(a, { name: "GeForce RTX 4090", load: 0.62, memUsed: 8 * 2 ** 30, memTotal: 24564 * 2 ** 20, temp: 55 });
  assert.equal(b.load, null);
  assert.deepEqual(s.parseNvidia(""), []);
});

test("macOS: ioreg and vm_stat", () => {
  const [g] = s.parseIoreg('+-o AGXAcceleratorG13X  <class AGXAcceleratorG13X>\n    {\n      "model" = "Apple M1 Pro"\n      "PerformanceStatistics" = {"In use system memory"=1073741824,"Device Utilization %"=37}\n    }\n');
  assert.deepEqual([g.name, g.load, g.memUsed, g.memTotal], ["Apple M1 Pro", 0.37, 2 ** 30, null]);
  const vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 5.\nPages wired down:   20.\nPages purgeable: 10.\nAnonymous pages: 100.\nPages occupied by compressor: 30.\n";
  assert.equal(s.parseVmStat(vm), 140 * 16384);
});

test("Linux: a sleeping NVIDIA card is let be", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-pci-"));
  const put = (dev, vendor, cls, status) => {
    fs.mkdirSync(path.join(d, dev, "power"), { recursive: true });
    for (const [f, v] of [["vendor", vendor], ["class", cls], ["power/runtime_status", status]]) fs.writeFileSync(path.join(d, dev, f), `${v}\n`);
  };
  put("a", "0x8086", "0x030000", "active");
  assert.equal(s.nvidiaAsleep(d), false, "none there");
  put("b", "0x10de", "0x030200", "suspended");
  put("c", "0x10de", "0x040300", "active"); // its sound
  assert.equal(s.nvidiaAsleep(d), true);
  put("b", "0x10de", "0x030200", "active");
  assert.equal(s.nvidiaAsleep(d), false);
  fs.rmSync(d, { recursive: true });
});

test("Linux: amdgpu's files; cards without a load reading are left out", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "maeve-drm-"));
  const put = (f, v) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), v); };
  put("card0/device/vendor", "0x8086\n");
  put("card1/device/gpu_busy_percent", "40\n");
  put("card1/device/mem_info_vram_used", "1000\n");
  put("card1/device/mem_info_vram_total", "4000\n");
  put("card1/device/hwmon/hwmon3/temp1_input", "44000\n");
  assert.deepEqual(s.sysfsGpus(d), [{ name: "AMD GPU", load: 0.4, temp: 44, memUsed: 1000, memTotal: 4000 }]);
  fs.rmSync(d, { recursive: true });
});

test("a real sample of this machine", async () => {
  const m = new s.SystemMonitor();
  await new Promise((r) => setTimeout(r, 300));
  const x = await m.sample();
  assert.equal(x.cpu.cores.length, os.cpus().length);
  assert.ok(x.cpu.load >= 0 && x.cpu.load <= 1);
  assert.ok(x.mem.used > 0 && x.mem.used < x.mem.total);
  assert.equal(x.gpus, null);
});
