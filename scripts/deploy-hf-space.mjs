#!/usr/bin/env node
/**
 * Automated Free 24/7 Cloud Deployer to Hugging Face Docker Spaces (2 vCPU, 16 GB RAM, 0 EUR, no card required).
 * Uses pure HTTPS Hugging Face Hub API (https://huggingface.co/api/...) with HF_TOKEN.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SPACE_SLUG = process.env.HF_SPACE_NAME || "is-auto-varna-studio";

async function main() {
  const token = (process.env.HF_TOKEN || "").trim();
  if (!token) {
    console.error("Missing HF_TOKEN environment variable.");
    process.exit(1);
  }

  const authHeaders = {
    Authorization: `Bearer ${token}`,
  };

  // 1. Resolve Hugging Face username
  const whoRes = await fetch("https://huggingface.co/api/whoami-v2", {
    headers: authHeaders,
  });
  if (!whoRes.ok) {
    throw new Error(`whoami-v2 HTTP ${whoRes.status}: ${await whoRes.text()}`);
  }
  const who = await whoRes.json();
  const username = who.name;
  if (!username) throw new Error("Could not resolve Hugging Face username from token.");

  const repoId = `${username}/${SPACE_SLUG}`;
  console.log(`[hf-deploy] Authenticated as "${username}". Target Space: ${repoId}`);

  // 2. Create Docker Space (idempotent if already exists)
  const createRes = await fetch("https://huggingface.co/api/repos/create", {
    method: "POST",
    headers: {
      ...authHeaders,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "space",
      name: SPACE_SLUG,
      sdk: "docker",
      private: false,
    }),
  });

  if (!createRes.ok && createRes.status !== 409) {
    const txt = await createRes.text();
    if (!txt.includes("already created") && !txt.includes("You already created")) {
      throw new Error(`repos/create HTTP ${createRes.status}: ${txt}`);
    }
  }
  console.log(`[hf-deploy] Docker Space ensured: https://huggingface.co/spaces/${repoId}`);

  // 3. Collect all git-tracked text files and build NDJSON commit payload
  const { stdout } = await execFileAsync("git", ["ls-files"]);
  const trackedFiles = stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const ndjsonLines = [
    JSON.stringify({
      key: "header",
      value: {
        summary: "Deploy IS AUTO Varna Video Studio & Autopilot",
        description: "Automated Docker Space deployment",
      },
    }),
  ];

  for (const relPath of trackedFiles) {
    let content = await fs.readFile(path.resolve(process.cwd(), relPath), "utf-8");
    if (relPath === "README.md" && !content.startsWith("---\n")) {
      content =
        [
          "---",
          "title: IS AUTO Varna Video Studio",
          "emoji: 🚗",
          "colorFrom: red",
          "colorTo: gray",
          "sdk: docker",
          "app_port: 7860",
          "---",
          "",
        ].join("\n") + content;
    }

    ndjsonLines.push(
      JSON.stringify({
        key: "file",
        value: {
          content: Buffer.from(content, "utf-8").toString("base64"),
          path: relPath,
          encoding: "base64",
        },
      }),
    );
  }

  const commitRes = await fetch(
    `https://huggingface.co/api/spaces/${repoId}/commit/main`,
    {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/x-ndjson",
      },
      body: ndjsonLines.join("\n") + "\n",
    },
  );

  if (!commitRes.ok) {
    throw new Error(`commit/main HTTP ${commitRes.status}: ${await commitRes.text()}`);
  }

  const subdomain = `${username}-${SPACE_SLUG}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-");
  const directAppUrl = `https://${subdomain}.hf.space`;
  const spacePageUrl = `https://huggingface.co/spaces/${repoId}`;

  console.log(`[hf-deploy] ✔ Code pushed successfully!`);
  console.log(`[hf-deploy] Direct App URL: ${directAppUrl}`);
  console.log(`[hf-deploy] Space Build URL: ${spacePageUrl}`);
}

main().catch((err) => {
  console.error("[hf-deploy] Deployment error:", err);
  process.exit(1);
});
