#!/usr/bin/env node
/*
 * 一键重建并推送版本标签以触发 GitHub Actions 发布：
 *   npm run release:tag                # 默认读取 package.json 的 version，生成 v<version>
 *   npm run release:tag -- v0.0.6      # 指定标签名（若不带 v 前缀会自动补上）
 *   npm run release:tag -- --allow-dirty
 *   npm run release:tag -- --dry-run   # 仅打印检查结果和即将执行的步骤，不修改标签
 */
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

function runGit(args, options = {}) {
  return spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
  });
}

function readPackageVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  if (!pkg.version) {
    throw new Error("package.json 中缺少 version 字段");
  }
  return String(pkg.version).trim();
}

function parseArgs(argv) {
  let rawTag = "";
  let allowDirty = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg === "--allow-dirty") {
      allowDirty = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数：${arg}`);
    } else if (!rawTag) {
      rawTag = arg.trim();
    } else {
      throw new Error(`多余参数：${arg}`);
    }
  }

  const base = rawTag || readPackageVersion();
  const tag = base.startsWith("v") ? base : `v${base}`;
  return { tag, allowDirty, dryRun };
}

function main() {
  const { tag, allowDirty, dryRun } = parseArgs(process.argv.slice(2));

  const statusRes = runGit(["status", "--porcelain"], { capture: true });
  if (statusRes.status !== 0) {
    throw new Error(statusRes.stderr || "检查 git 工作区状态失败");
  }
  const dirtyOutput = (statusRes.stdout || "").trim();
  if (dirtyOutput && !allowDirty) {
    console.error("[release:tag] 工作区存在未提交改动，请先 git commit（否则新标签不会包含这些改动）：");
    console.error(dirtyOutput);
    console.error("如确认不需要提交当前改动，可附加参数：npm run release:tag -- --allow-dirty");
    process.exit(1);
  }

  const headSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  console.log(`[release:tag] 目标标签：${tag} -> HEAD (${headSha})`);

  const localExists = runGit(["rev-parse", "-q", "--verify", `refs/tags/${tag}`], { capture: true }).status === 0;
  const remoteCheck = runGit(["ls-remote", "--exit-code", "--tags", "origin", `refs/tags/${tag}`], {
    capture: true,
  });

  if (remoteCheck.status !== 0 && remoteCheck.status !== 2) {
    throw new Error((remoteCheck.stderr || "").trim() || `查询远端标签失败（exit ${remoteCheck.status}）`);
  }
  const remoteExists = remoteCheck.status === 0;

  if (dryRun) {
    console.log(`[release:tag] (dry-run) 本地标签存在：${localExists}；远端标签存在：${remoteExists}`);
    console.log("[release:tag] (dry-run) 未执行任何修改。");
    return;
  }

  if (localExists) {
    console.log(`[release:tag] 删除本地旧标签 ${tag}...`);
    if (runGit(["tag", "-d", tag]).status !== 0) {
      process.exit(1);
    }
  }

  if (remoteExists) {
    console.log(`[release:tag] 删除远端旧标签 ${tag}...`);
    if (runGit(["push", "origin", "--delete", tag]).status !== 0) {
      process.exit(1);
    }
  }

  console.log(`[release:tag] 创建并推送标签 ${tag}...`);
  if (runGit(["tag", tag]).status !== 0) {
    process.exit(1);
  }
  if (runGit(["push", "origin", tag]).status !== 0) {
    process.exit(1);
  }

  console.log(`[release:tag] 完成！已推送 ${tag}，GitHub Actions 将自动开始打包与发布。`);
}

try {
  main();
} catch (error) {
  console.error(`[release:tag] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
