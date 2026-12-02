import { spawn, type ChildProcess } from "node:child_process";

export interface TunnelHandle {
  provider: "ngrok" | "cloudflare";
  url: string;
  stop: () => void;
}

export async function startTunnel(
  provider: "ngrok" | "cloudflare",
  port: number,
  log: (message: string) => void,
): Promise<TunnelHandle> {
  if (provider === "ngrok") {
    return startNgrok(port, log);
  }
  return startCloudflare(port, log);
}

async function startNgrok(port: number, log: (message: string) => void): Promise<TunnelHandle> {
  const child = spawn("ngrok", ["http", String(port), "--log", "stdout", "--log-format", "json"], {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  const url = await waitForUrl(child, (chunk) => {
    log(`[ngrok] ${chunk.trim()}`);
    const match = chunk.match(/https:\/\/[a-z0-9.-]+\.ngrok(?:-free|-app)?\.[a-z.]+/i);
    if (match) return match[0];
    try {
      const line = JSON.parse(chunk);
      if (typeof line.url === "string" && line.url.startsWith("https://")) return line.url;
      if (typeof line.msg === "string") {
        const nested = line.msg.match(/https:\/\/[a-z0-9.-]+\.ngrok(?:-free|-app)?\.[a-z.]+/i);
        if (nested) return nested[0];
      }
    } catch {
      // not json
    }
    return undefined;
  });
  return { provider: "ngrok", url, stop: () => child.kill("SIGTERM") };
}

async function startCloudflare(port: number, log: (message: string) => void): Promise<TunnelHandle> {
  const child = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${port}`], {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  const url = await waitForUrl(child, (chunk) => {
    log(`[cloudflared] ${chunk.trim()}`);
    const match = chunk.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    return match?.[0];
  });
  return { provider: "cloudflare", url, stop: () => child.kill("SIGTERM") };
}

function waitForUrl(
  child: ChildProcess,
  extract: (chunk: string) => string | undefined,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for tunnel HTTPS URL"));
    }, 30_000);

    const onData = (data: Buffer) => {
      buffer += data.toString("utf8");
      for (const line of buffer.split(/\r?\n/)) {
        const url = extract(line);
        if (url) {
          cleanup();
          resolve(url.replace(/\/+$/, ""));
          return;
        }
      }
      if (buffer.length > 50_000) buffer = buffer.slice(-10_000);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`Tunnel process exited (code ${code}) before publishing a URL`));
    };

    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      child.off("error", onError);
      child.off("exit", onExit);
    };

    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}
