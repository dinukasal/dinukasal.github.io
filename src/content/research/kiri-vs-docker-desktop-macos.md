---
title: "Kiri vs Docker Desktop on macOS"
description: "Research: benchmarking Kiri 0.3.2, a Rust Docker-API-compatible container runtime, against Docker Desktop for building and running real workloads (a Next.js production image and a Bun/Playwright backend stack) on an Apple-silicon Mac."
ogTitle: "Kiri vs Docker Desktop on macOS - Research"
ogDescription: "Container start time, cold and warm Next.js builds, CPU scaling, memory footprint, Playwright/Chromium support and failure modes: a measured comparison of Kiri and Docker Desktop."
---
# Kiri vs Docker Desktop on macOS: a measured comparison

**Container start time, Next.js build throughput, CPU scaling, memory footprint and failure modes**

*Test date: 2026-12-08 · Apple-silicon Mac (arm64), macOS · Kiri 0.3.2 · Docker Desktop 4.102.0 (Engine 29.10.1)*

---

## Abstract

Kiri is a small container runtime written in Rust that implements the Docker Engine API, positioned as a lightweight replacement for Docker Desktop on macOS, Windows and Linux. This report measures both runtimes on one machine against a real workload: the multi-stage production Dockerfile of a Next.js 15.5.18 price-comparison site (`web application`), which installs dependencies with `npm ci`, runs a Jest gate, prerenders 482 static pages and asserts that price pages are non-empty.

Headline results:

1. **Container start is ~5x faster on Kiri.** `docker run --rm alpine true`, 10 runs: p50 **36.0 ms** on Kiri vs **179.9 ms** on Docker Desktop. Through Kiri's API directly (no CLI) the daemon completes the same lifecycle in **~3 ms p50**.
2. **Cold builds are close once Kiri has CPUs.** With Kiri's VM at 6 vCPU, the cold `next build` took **196.9 s** against Docker Desktop's **181.8 s** at 11 vCPU (~8% slower with roughly half the cores). `npm ci` was identical (58.8 s vs 58.6 s).
3. **Kiri is much lighter.** After the builds, the Virtualization.framework VM process held **27.3 MB** RSS on Kiri (memory ballooned) vs **404.8 MB** on Docker Desktop; Kiri's daemon/UI processes totalled ~43 MB vs ~250 MB. Kiri's VM also sleeps after 60 s idle.
4. **CPUs dominate Kiri's build performance.** At its default 2 vCPU, a warm-cache `next build` took **321.9 s**; at 6 vCPU a fully warm one took **35.7 s**. The CPU count is configurable (`KIRI_CPUS`, `~/.kiri/vm.json`, or Settings).
5. **One reliability gap.** When the host disk filled to ~1 GiB free, Kiri's VM filesystem went read-only mid-build (`EROFS`, `metadata_v2.db: read-only file system`) and the engine had to be restarted after freeing space. Docker Desktop was not exercised under that condition but has historically degraded more gracefully.
6. **A second, very different workload also runs.** The `backend` compose stack (MongoDB 8.2.12, Redis 7 and a Bun/TypeScript API image with distro Chromium) built and started on Kiri with every service healthy and `/api/health` returning HTTP 200. `cap_add: SYS_ADMIN` is accepted and headless Chromium from the image renders, covering what the Playwright scraping worker needs.

The honest summary: for this project, Kiri matches Docker Desktop on build speed when configured with comparable CPU, and wins clearly on startup latency, idle behaviour and host memory. Docker Desktop remains the safer default under resource pressure.

---

## 1. Test environment

| | |
|---|---|
| Host | Apple-silicon Mac (arm64), macOS, ~460 GB APFS data volume |
| Runtime A | Kiri 0.3.2 (`/opt/homebrew/bin/kiri`), VM 6 vCPU / 8 GB after configuration (default 2 vCPU / 8 GB) |
| Runtime B | Docker Desktop 4.102.0, Engine 29.10.1, VM 11 vCPU / 8 GB |
| Docker CLI | Docker Engine Community 29.10.1, buildx v0.39.0, compose v5.8.1 |
| Workload | `web application`: Next.js 15.5.18, React 19, multi-stage `Dockerfile` on `node:26-alpine` |
| Workload 2 | `backend` dev compose: `mongo:8.2.12`, `redis:7-alpine`, API image from `oven/bun:1-debian` + distro Chromium |
| Build args | `REDACTED` (from `environment file`), `REDACTED=true`; API URL left at the Dockerfile's production default |

Both runtimes use BuildKit for builds (Kiri v0.33.1 builder, Docker Desktop its own). Both run on arm64 natively; no emulation was involved.

Kiri's CPU count is a VM setting, not a container limit. It was changed by writing `~/.kiri/vm.json` as `{"cpus":6}` and restarting the engine; `kiri engine status --json` then reported `"cpus":6`.

---

## 2. Methodology

### 2.1 Container lifecycle

Ten iterations of `docker --context <ctx> run --rm alpine true`, timed with `time.perf_counter()` around the subprocess, reporting p50/min/p90. Separately, `kiri bench --runs 30` measures the daemon's Docker-API lifecycle with 30 runs plus 5 warm-ups, both through the API and through the CLI.

### 2.2 Image builds

The same `docker build` command against each context, with `--progress=plain`, and per-step wall times read from the BuildKit log. Three build experiments were run:

- **Warm, 2 vCPU (Kiri default):** dependencies and Jest were cached; the Next cache had been partially populated by an earlier interrupted build.
- **Warm, 6 vCPU:** dependencies and Jest cached; the Next cache was fully populated by the previous successful build.
- **Cold, 6 vCPU vs Docker Desktop:** Kiri's build cache was pruned first (`buildx prune -af`, 6.6 GB) so both runtimes started from an empty cache. Docker Desktop's build was the first one on that runtime and was cold by construction.

Because cache warmth is the largest confounder, the cold pair is the comparison to trust for build throughput; the warm runs are reported only for CPU scaling.

### 2.3 Memory and storage

Process RSS sampled with `ps` for the Virtualization.framework VM helper, the Kiri daemon/UI and the Docker Desktop processes after builds completed. Note that RSS of a VM process reflects host-resident pages, not guest memory; Kiri's balloon returns unused memory, so its number fluctuates and under-reports guest usage. Storage figures come from `kiri storage status`, `docker system df` and the `Docker.raw` file.

---

## 3. Results

### 3.1 Container start time

| Benchmark | Kiri | Docker Desktop |
|---|---|---|
| `docker run --rm alpine true`, 10 runs, p50 | **36.0 ms** | 179.9 ms |
| min / p90 | 26.6 / 60.9 ms | 154.5 / 206.1 ms |
| Daemon Docker-API lifecycle, `--network none` (30 runs), p50 | **3.18 ms** | not measured (runtime exposes no equivalent) |
| Daemon Docker-API lifecycle via CLI, `--network none`, p50 | 16.04 ms | not measured |

Kiri's own documentation claims roughly 80x faster container start than Docker Desktop; the end-to-end CLI number here is ~5x, which includes CLI process startup and bridge networking. Measured at the daemon API it is sub-4 ms.

### 3.2 Build throughput (cold caches)

| Step | Kiri, 6 vCPU | Docker Desktop, 11 vCPU |
|---|---|---|
| `npm ci --legacy-peer-deps` | 58.8 s | 58.6 s |
| Jest gate | 1.0 s | 1.3 s |
| `next build` (482 pages) | **196.9 s** | **181.8 s** |
| Prerendered-price assertion | 0.1 s | 0.3 s |

Kiri produced the same image successfully (`exit 0`) with real prices on the prerendered pages.

### 3.3 CPU scaling on Kiri (warm cache, confounded)

| Configuration | `next build` |
|---|---|
| 2 vCPU (default), partially warm cache | 321.9 s |
| 6 vCPU, fully warm cache | 35.7 s |

This is a 2-to-6 vCPU change *and* a change in cache warmth, so the 9x figure is not purely CPU scaling. What it does show is that Kiri's default 2 vCPU is a poor setting for a Next.js build: the cold 6-vCPU build (196.9 s) is far closer to Docker Desktop's 11-vCPU result than the 2-vCPU number suggests.

### 3.4 Memory footprint

| Measurement (after builds) | Kiri | Docker Desktop |
|---|---|---|
| VM helper process RSS | 27.3 MB | 404.8 MB |
| Daemon/UI processes total RSS | ~43 MB | ~250 MB |
| Idle behaviour | VM sleeps after 60 s; daemon ~15 MB | VM stays resident |

During an active build the Kiri VM process was observed at ~1.6 GB RSS, so Kiri's advantage is mostly at idle: the balloon gives memory back and the VM sleeps, while Docker Desktop's VM stays up. With five containers running, `kiri engine status --json` reported ~0.7 GB used against the 8 GiB limit with a ~5 GB balloon - the guest only grows as load requires.

### 3.5 Storage

| | Kiri | Docker Desktop |
|---|---|---|
| Disk model | Sparse VM disk, 64 GB configured limit | `Docker.raw` (sparse), 144 GB logical |
| Used for this workload | ~5-6 GB | comparable image + build cache |

Both are sparse files, so logical size is not actual usage. Kiri's default limit is smaller, which is worth knowing before a large build cache accumulates. Accumulated across all images (different workloads, so indicative only), the store was 9.5 GB taken on macOS (10.2 GB inside the VM) versus 19 GB actual for `Docker.raw`.

### 3.6 Second workload: backend backend stack

| Check | Result |
|---|---|
| Image build (BuildKit, `oven/bun:1-debian` + apt Chromium) | ok |
| MongoDB 8.2.12 / Redis 7 health | both healthy |
| API container | healthy, `GET /api/health` -> HTTP 200 `{"status":"ok",...}` |
| `cap_add: SYS_ADMIN` (alpine test container) | accepted |
| Headless Chromium from the image | renders (`--dump-dom` returned the DOM) |

One app-level caveat, not a runtime one: the API refuses to start without `REDACTED` when `REDACTED=production` (the dev compose does not pass one), so a temporary compose override supplied it - the repository was not modified. The production compose also bind-mounts `/data/app` (absent on this Mac) and publishes a fixed port; the dev compose avoids both.

### 3.7 Single-threaded throughput

A 200,000-iteration POSIX shell loop in the same `alpine:3` image, two runs each: Kiri **0.25 / 0.27 s** (2 vCPU reported by `kiri engine status` at the time) vs Docker Desktop **0.44 / 0.39 s** (11 vCPU). Indicative only, but it shows that Kiri's smaller vCPU allocation is not a single-threaded penalty; the cost is parallel throughput.

---

## 4. Failure mode: full host disk

With ~1 GiB free on the Mac, the Kiri build failed in `next build` with:

```
[Error: EROFS: read-only file system, open '/app/.next/server/app/blog/....rsc']
ERROR: error committing ...: write /var/lib/buildkit/runc-overlayfs/metadata_v2.db: read-only file system
```

The VM's filesystem had been forced read-only because the host could not allocate space for it. `kiri engine restart` itself then failed with `No space left on device (os error 28)`. After clearing the npm cache (~9 GB) the engine restarted, and the same Dockerfile built successfully. This is an environmental failure, not a Dockerfile incompatibility, but it is a sharp edge: Kiri surfaces it as a confusing `EROFS` inside the build rather than a clear "disk full" message.

---

## 5. Discussion

- **When Kiri wins:** short-lived containers, many small runs, idle laptops, low-memory machines. Start latency is ~5x lower end-to-end and ~50x lower at the API, memory at idle is an order of magnitude smaller, and the VM sleeps.
- **When Docker Desktop wins:** out of the box build speed (more vCPUs by default), predictability under resource pressure, and ecosystem maturity. If you build a lot, raise Kiri's `KIRI_CPUS` before judging it.
- **For this project specifically:** the built Next.js server ran correctly under Kiri (`/`, `/`, `/vegetables`, `/items/example` all HTTP 200 with real prices and no "empty placeholder" sections). The unrelated backend backend stack (MongoDB, Redis, Bun, Chromium) also built and ran correctly, including `SYS_ADMIN` for Playwright. Kiri is a credible runtime for both; Docker Desktop is the less surprising build environment.

---

## 6. Limitations

- One machine, one project, one run per configuration; no variance estimate for the cold builds.
- Cache warmth differed between the warm experiments; only the cold pair is apples-to-apples.
- Kiri at 11 vCPU was not tested, so the CPU-normalised build comparison is incomplete.
- RSS is not guest memory; Kiri's ballooning makes the two memory numbers directionally, not precisely, comparable.
- Docker Desktop was not tested during the disk-full incident.
- The backend stack check is a single functional run; the single-threaded loop comparison has only two runs per runtime.

---

## 7. Reproduction

```sh
# container start
for ctx in desktop-linux kiri; do docker --context "$ctx" run --rm alpine true; done
kiri bench --runs 30

# CPU configuration
printf '{"cpus":6}\n' > ~/.kiri/vm.json && kiri engine restart
kiri engine status --json | grep -o '"cpus":[0-9]*'

# image build (same Dockerfile for both runtimes)
docker --context kiri build --progress=plain -t app-kiri-test \
  --build-arg REDACTED=... --build-arg REDACTED=true .
docker --context desktop-linux build --progress=plain -t app-dd-test \
  --build-arg REDACTED=... --build-arg REDACTED=true .

# run
docker --context kiri run -d --name app -p 3100:3000  app-kiri-test
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/

# second workload (dev compose; REDACTED via a temporary override, repo untouched)
cd backend
docker compose -f docker-compose.dev.yml up -d --build
docker compose -f docker-compose.dev.yml ps
curl -s -w '\n%{http_code}\n' http://localhost:<port>/api/health
docker compose -f docker-compose.dev.yml down
```

---

## 8. Conclusion

Kiri 0.3.2 is a genuine drop-in for the Docker CLI and a much lighter runtime on macOS: 36 ms vs 180 ms container starts, tens of MB vs hundreds of MB at idle, and a VM that sleeps. For this Next.js project it builds the production image and runs it correctly. Build throughput is on par with Docker Desktop once the VM is given 6 vCPUs (196.9 s vs 181.8 s for a cold `next build`), and its default 2 vCPU is the main thing holding it back. The one caveat is robustness: a full host disk turns into an opaque read-only filesystem inside the VM, so keep headroom if you adopt it for CI-like workloads. The same conclusion held for a second, unrelated workload - the backend backend stack (MongoDB, Redis, Bun and Chromium) built and ran correctly, with `SYS_ADMIN` and headless Chromium working for Playwright.
