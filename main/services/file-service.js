const fs = require("fs/promises");
const path = require("path");
const { spawn } = require("child_process");
const { createWriteStream } = require("fs");
const yauzl = require("yauzl");
const { app, shell } = require("electron");
const { path7za } = require("7zip-bin");

const get7zaPath = () => {
  if (process.platform !== "win32") return null;

  if (app.isPackaged) {
    return path.join(process.resourcesPath, "bin", "7za.exe");
  }

  return path7za;
};

const { DEFAULT_SOURCE_FOLDER, DEFAULT_VERSION, REPLACE_FOLDERS, REPLACE_PATTERNS } = require("../config");
const { parseTargetVersion, compareVersions } = require("./version-service");

const ensureFolder = async folderPath => {
  await fs.mkdir(folderPath, { recursive: true });
};

const toTargetFolder = (baseFolder, relativeFolder) => path.join(baseFolder, ...relativeFolder.split(/[/\\]/));

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const extractZipSortMeta = fileName => {
  const normalizedName = String(fileName || "");
  const versionMatch = normalizedName.match(/v?(\d+\.\d+\.\d+\.\d+)/i);
  const version = versionMatch ? versionMatch[1] : "";
  const prefix = normalizedName.slice(0, versionMatch ? versionMatch.index : normalizedName.length).replace(/[-_.\s]+$/, "");

  return {
    prefix,
    version,
  };
};

const compareZipFileNames = (leftName, rightName) => {
  const leftMeta = extractZipSortMeta(leftName);
  const rightMeta = extractZipSortMeta(rightName);

  return leftMeta.prefix.localeCompare(rightMeta.prefix, "zh-CN") || compareVersions(leftMeta.version, rightMeta.version) || leftName.localeCompare(rightName, "zh-CN");
};

const resolveFirmwareBaseFolder = ({ exePath, prefix, version, rootPath }) => {
  if (exePath) {
    return path.join(path.dirname(exePath), "firmware");
  }

  const prefixFolder = prefix === "Scada" ? "Haiwell" : prefix;
  return path.join(rootPath || "", `${prefix}-v${version}`, `${prefixFolder}Dir`, "firmware");
};

const deleteDirWithCmd = targetDir =>
  new Promise(resolve => {
    const proc = spawn("cmd", ["/c", "rd", "/s", "/q", targetDir], {
      windowsHide: true,
      stdio: "ignore",
    });

    proc.on("error", error => resolve({ ok: false, error }));
    proc.on("close", async code => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }

      try {
        await fs.stat(targetDir);
        resolve({ ok: false, error: new Error(`rd 退出码: ${code}`) });
      } catch {
        resolve({ ok: true });
      }
    });
  });

const launchExe = async exePath => {
  if (!exePath) return { success: false, message: "未提供可执行文件路径。" };

  try {
    const stat = await fs.stat(exePath);
    if (!stat.isFile()) {
      return { success: false, message: "目标不是可执行文件。" };
    }

    if (process.platform === "win32") {
      const shellError = await shell.openPath(exePath);
      if (!shellError) {
        return { success: true, message: "程序已启动。" };
      }

      return await new Promise(resolve => {
        let settled = false;
        const finish = result => {
          if (settled) return;
          settled = true;
          resolve(result);
        };

        const child = spawn("cmd.exe", ["/d", "/s", "/c", "start", "", `"${exePath}"`], {
          cwd: path.dirname(exePath),
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });

        child.once("spawn", () => {
          child.unref();
          finish({ success: true, message: `系统已启动程序。Shell提示: ${shellError}` });
        });
        child.once("error", error => {
          finish({ success: false, message: `启动失败: ${shellError}; 回退启动失败: ${error.message}` });
        });
      });
    }

    const child = spawn(exePath, [], {
      cwd: path.dirname(exePath),
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return { success: true, message: "程序已启动。" };
  } catch (error) {
    return { success: false, message: `启动失败: ${error.message}` };
  }
};

const deleteVersionFolder = async folderPath => {
  if (!folderPath) {
    return { success: false, message: "未提供要删除的目录。" };
  }

  try {
    const stat = await fs.stat(folderPath);
    if (!stat.isDirectory()) {
      return { success: false, message: "目标路径不是目录。" };
    }
  } catch {
    return { success: false, message: "目标目录不存在或无法访问。" };
  }

  const closed = await closeProcessesUnderRoot(folderPath);

  try {
    await wait(300);
    await fs.rm(folderPath, { recursive: true, force: true });

    try {
      await fs.stat(folderPath);
      return { success: false, message: "删除失败：目录仍然存在。" };
    } catch {
      return {
        success: true,
        message: closed.closed > 0
          ? `删除成功。已自动关闭进程: ${closed.names.join("、")}`
          : "删除成功。",
      };
    }
  } catch (error) {
    if (process.platform === "win32") {
      let lastError = error;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await closeProcessesUnderRoot(folderPath);
        await wait(300 * (attempt + 1));

        const result = await deleteDirWithCmd(folderPath);
        if (result.ok) {
          return { success: true, message: "删除成功。已自动关闭占用进程。" };
        }

        lastError = result.error || lastError;
      }

      return { success: false, message: `删除失败: ${lastError.message}` };
    }

    return { success: false, message: `删除失败: ${error.message}` };
  }
};

const replaceFirmwareFiles = async (event, payload, store) => {
  const sourceFolder = payload?.sourceFolder?.trim() || DEFAULT_SOURCE_FOLDER;
  const parsedTarget = parseTargetVersion(payload?.version?.trim() || DEFAULT_VERSION, payload?.targetPrefix);
  const version = parsedTarget.version || DEFAULT_VERSION;
  const prefix = parsedTarget.prefix || "Scada";

  store.set("version", version);
  store.set("sourceFolder", sourceFolder);

  const exePath = payload?.exePath?.trim() || "";
  const baseFolder = resolveFirmwareBaseFolder({
    exePath,
    prefix,
    version,
    rootPath: store.get("rootPath"),
  });

  const sendLog = msg => {
    try {
      event.sender.send("replace-log", msg);
    } catch {
      // 窗口关闭后忽略推送失败
    }
  };

  sendLog(`源文件夹: ${sourceFolder}`);
  sendLog(`目标版本: ${version}`);
  sendLog(`目标类型: ${prefix}`);
  if (exePath) {
    sendLog(`目标程序: ${exePath}`);
  }
  sendLog(`目标路径: ${baseFolder}`);

  let copiedFiles = 0;
  let cleanedFiles = 0;
  let matchedFiles = 0;

  try {
    const sourceStat = await fs.stat(sourceFolder);
    if (!sourceStat.isDirectory()) {
      return { success: false, message: "源文件夹不存在或不是目录。" };
    }
  } catch (error) {
    sendLog(`无法访问源文件夹: ${error.message}`);
    return { success: false, message: "无法访问源文件夹。" };
  }

  try {
    for (const folder of REPLACE_FOLDERS) {
      const targetFolder = toTargetFolder(baseFolder, folder);
      try {
        await ensureFolder(targetFolder);
        const entries = await fs.readdir(targetFolder, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          await fs.rm(path.join(targetFolder, entry.name), { force: true });
          cleanedFiles += 1;
        }
        sendLog(`清理完成: ${targetFolder}`);
      } catch (error) {
        sendLog(`清理失败: ${targetFolder} (${error.message})`);
      }
    }

    const sourceEntries = await fs.readdir(sourceFolder, { withFileTypes: true });
    for (const entry of sourceEntries) {
      if (!entry.isFile()) continue;

      const fileName = entry.name;
      const sourcePath = path.join(sourceFolder, fileName);
      for (const pattern of REPLACE_PATTERNS) {
        if (!pattern.regex.test(fileName)) continue;
        matchedFiles += 1;
        const targetFolder = toTargetFolder(baseFolder, pattern.target);
        try {
          await ensureFolder(targetFolder);
          await fs.copyFile(sourcePath, path.join(targetFolder, fileName));
          copiedFiles += 1;
          sendLog(`复制 ${fileName} -> ${targetFolder}`);
        } catch (error) {
          sendLog(`复制失败 ${fileName} -> ${targetFolder} (${error.message})`);
        }
      }
    }

    sendLog("─────────────────────────");
    sendLog(`清理文件数: ${cleanedFiles}`);
    sendLog(`匹配文件数: ${matchedFiles}`);
    sendLog(`复制文件数: ${copiedFiles}`);

    return { success: true, message: "文件替换执行完成。" };
  } catch (error) {
    sendLog(`执行失败: ${error.message}`);
    return { success: false, message: "文件替换执行失败。" };
  }
};

const listZipFiles = async folderPath => {
  if (!folderPath) return { error: "未提供文件夹路径" };

  try {
    const entries = await fs.readdir(folderPath, { withFileTypes: true });
    const zipFiles = entries
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(".zip"))
      .map(entry => ({
        name: entry.name,
        filePath: path.join(folderPath, entry.name),
      }))
      .sort((left, right) => compareZipFileNames(left.name, right.name));
    return { files: zipFiles };
  } catch (error) {
    return { error: error.message };
  }
};

const extractZipLegacy = async (event, payload) => {
  const startedAt = Date.now();

  const sendLog = msg => {
    try {
      event.sender.send("extract-log", msg);
    } catch {
      // 忽略窗口关闭后的推送异常
    }
  };

  const sendProgress = (pct, label) => {
    sendLog(`PROGRESS:${Math.round(pct)}/100:${label}`);
  };

  const formatDuration = milliseconds => {
    if (milliseconds < 1000) return `${milliseconds}毫秒`;

    const totalSeconds = milliseconds / 1000;
    if (totalSeconds < 60) return `${totalSeconds.toFixed(2)}秒`;

    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds - minutes * 60;
    return `${minutes}分${seconds.toFixed(1)}秒`;
  };

  const sendSuccessDuration = methodName => {
    sendLog(`解压耗时: ${formatDuration(Date.now() - startedAt)}`);
    sendLog(`解压完成方式: ${methodName}`);
  };

  if (process.platform === "win32") {
    const sevenZipPath = await find7ZipAtEntry();
    if (sevenZipPath && zipPath && targetRoot) {
      const zipName = path.basename(zipPath, ".zip");
      const priorityDestPath = path.join(targetRoot, zipName);
      const priorityResult = await new Promise(resolve => {
        sendLog("正在使用 7-Zip 解压，提升大型压缩包解压速度...");
        sendProgress(5, "正在启动 7-Zip...");
        let stderr = "";
        let spawnFailed = false;
        const proc = spawn(sevenZipPath, ["x", zipPath, `-o${priorityDestPath}`, "-y"], {
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
        });
        proc.stderr?.on("data", chunk => {
          stderr += String(chunk);
        });
        proc.on("error", error => {
          spawnFailed = true;
          sendLog(`7-Zip 不可用: ${error.message}，切换到 tar.exe。`);
          resolve({ success: false });
        });
        proc.on("close", code => {
          if (spawnFailed) return;
          if (code === 0) {
            sendProgress(100, "全部完成！");
            sendLog("─────────────────────────");
            sendSuccessDuration("7-Zip");
            sendLog(`解压完成！目标路径: ${priorityDestPath}`);
            resolve({ success: true, destPath: priorityDestPath });
            return;
          }
          sendLog(`7-Zip 解压失败${stderr.trim() ? `: ${stderr.trim()}` : `（退出码: ${code}）`}，切换到 tar.exe。`);
          resolve({ success: false });
        });
      });
      if (priorityResult.success) {
        return { success: true, message: "解压完成。", destPath: priorityResult.destPath };
      }
    }
  }

  if (!zipPath) {
    sendLog("错误：未指定源文件。");
    return { success: false, message: "未指定源文件。" };
  }

  if (!targetRoot) {
    sendLog("错误：未指定解压根目录。");
    return { success: false, message: "未指定解压根目录。" };
  }

  const zipName = path.basename(zipPath, ".zip");
  const destPath = path.join(targetRoot, zipName);

  sendLog(`源文件:   ${zipPath}`);
  sendLog(`解压目录: ${destPath}`);
  sendProgress(0, "正在打开压缩文件...");

  try {
    await fs.mkdir(destPath, { recursive: true });
  } catch (error) {
    sendLog(`创建目标目录失败: ${error.message}`);
    return { success: false, message: `创建目标目录失败: ${error.message}` };
  }

  const countZipEntries = () =>
    new Promise(resolve => {
      const proc = spawn("tar", ["-tf", zipPath, "-v"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      proc.stdout?.on("data", chunk => {
        stdout += String(chunk).replace(/\r/g, "");
      });
      proc.on("error", () => resolve(0));
      proc.on("close", code => {
        if (code !== 0) {
          resolve(0);
          return;
        }
        const count = stdout
          .split("\n")
          .filter(line => line.trim())
          .length;
        resolve(count);
      });
    });

  const extractZipWithSystemTar = (zipPath, destPath, sendLog, sendProgress) =>
    new Promise(resolve => {
      if (process.platform !== "win32") {
        resolve({ available: false, result: null });
        return;
      }

      sendLog("正在使用系统原生解压工具，提升大型压缩包解压速度...");
      sendProgress(5, "正在启动原生解压工具...");

      let stderr = "";
      let spawnFailed = false;

      const proc = spawn("tar", ["-xf", zipPath, "-C", destPath], {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      });

      proc.stderr?.on("data", chunk => {
        stderr += String(chunk);
        if (stderr.length > 4096) stderr = stderr.slice(-4096);
      });

      proc.on("error", () => {
        spawnFailed = true;
        sendLog("系统原生解压不可用，切换到内置解压方式。");
        resolve({ available: false, result: null });
      });

      proc.on("close", code => {
        if (spawnFailed) return;
        if (code === 0) {
          sendProgress(100, "全部完成！");
          sendLog("─────────────────────────");
          sendSuccessDuration("系统原生解压");
          sendLog(`解压完成！目标路径: ${destPath}`);
          resolve({
            available: true,
            result: { success: true, message: "解压完成。", destPath },
          });
          return;
        }

        const detail = stderr.trim();
        sendLog(`系统原生解压失败${detail ? `: ${detail}` : `（退出码: ${code}）`}，切换到内置解压方式。`);
        resolve({ available: false, result: null });
      });
    });

  const tarResult = await extractZipWithSystemTar(zipPath, destPath, sendLog, sendProgress);
  if (tarResult.available) return tarResult.result;

  const runExternalExtractor = (executable, args, displayName, options = {}) =>
    new Promise(resolve => {
      sendLog(`正在使用 ${displayName} 解压，提升大型压缩包解压速度...`);
      sendProgress(5, `正在启动${displayName}...`);

      let stderr = "";
      let spawnFailed = false;
      let lastReportedProgress = 5;
      let progressBuffer = "";
      let outputLineBuffer = "";
      let processedEntries = 0;

      const proc = spawn(executable, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const reportExternalProgress = chunk => {
        progressBuffer = (progressBuffer + String(chunk)).slice(-8192);
        const matches = [...progressBuffer.matchAll(/(\d{1,3})%/g)];
        if (matches.length === 0) return;

        const pct = Math.min(99, Math.max(5, Number(matches[matches.length - 1][1])));
        if (pct > lastReportedProgress && pct - lastReportedProgress >= 1) {
          lastReportedProgress = pct;
          sendProgress(pct, `正在使用 ${displayName} 解压...`);
        }
      };

      proc.stdout?.on("data", chunk => {
        reportExternalProgress(chunk);

        if (options.countOutputLines && options.entryCount > 0) {
          outputLineBuffer += String(chunk).replace(/\r/g, "");
          const lines = outputLineBuffer.split("\n");
          outputLineBuffer = lines.pop() || "";
          processedEntries += lines.filter(line => line.trim()).length;

          const pct = Math.min(99, Math.max(5, Math.round((processedEntries / options.entryCount) * 100)));
          if (pct > lastReportedProgress) {
            lastReportedProgress = pct;
            sendProgress(pct, `正在使用 ${displayName} 解压...`);
          }
        }
      });
      proc.stderr?.on("data", chunk => {
        stderr += String(chunk);
        reportExternalProgress(chunk);
        if (stderr.length > 4096) stderr = stderr.slice(-4096);
      });

      proc.on("error", error => {
        spawnFailed = true;
        sendLog(`${displayName}不可用: ${error.message}`);
        resolve({ available: false, result: null });
      });

      proc.on("close", code => {
        if (spawnFailed) return;
        if (code === 0) {
          sendProgress(100, "全部完成！");
          sendLog("─────────────────────────");
          sendSuccessDuration(displayName);
          sendLog(`解压完成！目标路径: ${destPath}`);
          resolve({ success: true });
          return;
        }

        sendLog(`${displayName}解压失败${stderr.trim() ? `: ${stderr.trim()}` : `（退出码: ${code}）`}`);
        resolve({ success: false });
      });
    });

  sendLog("当前解压方式: yauzl 内置解压");

  const count = await countZipEntries();
  let done = 0;
  let failed = false;

  sendLog(`共 ${count} 个条目，开始解压...`);
  zipfile.readEntry();

  zipfile.on("entry", entry => {
    const resolvedDest = path.resolve(destPath, entry.fileName);
    if (!resolvedDest.startsWith(path.resolve(destPath) + path.sep)) {
      failed = true;
      sendLog(`检测到非法压缩包路径，已停止: ${entry.fileName}`);
      zipfile.close();
      resolve({ success: false, message: "压缩包包含非法路径，解压已停止。" });
      return;
    }

    if (entry.fileName.endsWith("/")) {
      fs.mkdir(resolvedDest, { recursive: true })
        .catch(error => sendLog(`创建目录失败 [${entry.fileName}]: ${error.message}`))
        .finally(() => {
          done += 1;
          sendProgress((done / count) * 100, entry.fileName);
          zipfile.readEntry();
        });
      return;
    }

    fs.mkdir(path.dirname(resolvedDest), { recursive: true })
      .then(
        () =>
          new Promise((resolveStream, rejectStream) => {
            zipfile.openReadStream(entry, (streamError, readStream) => {
              if (streamError) {
                rejectStream(streamError);
                return;
              }

              const writer = createWriteStream(resolvedDest);
              readStream.pipe(writer);
              writer.on("finish", resolveStream);
              writer.on("error", rejectStream);
            });
          })
      )
      .then(() => {
        done += 1;
        sendProgress((done / count) * 100, entry.fileName);
        zipfile.readEntry();
      })
      .catch(writeError => {
        failed = true;
        sendLog(`解压失败 [${entry.fileName}]: ${writeError.message}`);
        zipfile.close();
        resolve({ success: false, message: `解压失败: ${writeError.message}` });
      });
  });

  zipfile.on("end", () => {
    if (failed) return;
    sendProgress(100, "全部完成！");
    sendLog("─────────────────────────");
    sendSuccessDuration("yauzl 内置解压");
    sendLog(`解压完成！目标路径: ${destPath}`);
    resolve({ success: true, message: "解压完成。", destPath });
  });

  zipfile.on("error", zipError => {
    if (failed) return;
    failed = true;
    sendLog(`解压错误: ${zipError.message}`);
    resolve({ success: false, message: `解压错误: ${zipError.message}` });
  });
};

const extractZip = async (event, payload) => {
  const startedAt = Date.now();
  const { zipPath, targetRoot, extractMethod: payloadExtractMethod } = payload || {};
  const extractMethod = ["default", "7za", "tar", "yauzl"].includes(payloadExtractMethod) ? payloadExtractMethod : "default";

  const sendLog = msg => {
    try {
      event.sender.send("extract-log", msg);
    } catch {
      // 窗口关闭后忽略推送失败
    }
  };
  const sendProgress = (pct, label) => {
    sendLog(`PROGRESS:${Math.round(pct)}/100:${label || ""}`);
  };

  const formatDuration = milliseconds => {
    if (milliseconds < 1000) return `${milliseconds}毫秒`;

    const totalSeconds = milliseconds / 1000;
    if (totalSeconds < 60) return `${totalSeconds.toFixed(2)}秒`;

    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds - minutes * 60;
    return `${minutes}分${seconds.toFixed(1)}秒`;
  };

  const sendSuccessDuration = methodName => {
    sendLog(`解压耗时: ${formatDuration(Date.now() - startedAt)}`);
    sendLog(`解压完成方式: ${methodName}`);
  };

  if (!zipPath) {
    sendLog("错误：未指定源文件。");
    return { success: false, message: "未指定源文件。" };
  }
  if (!targetRoot) {
    sendLog("错误：未指定解压根目录。");
    return { success: false, message: "未指定解压根目录。" };
  }

  const zipName = path.basename(zipPath, path.extname(zipPath));
  const destPath = path.join(targetRoot, zipName);
  sendLog(`源文件:   ${zipPath}`);
  sendLog(`解压目录: ${destPath}`);

  try {
    await fs.mkdir(destPath, { recursive: true });
  } catch (error) {
    sendLog(`创建目标目录失败: ${error.message}`);
    return { success: false, message: `创建目标目录失败: ${error.message}` };
  }

  const countZipEntries = () =>
    new Promise(resolve => {
      const proc = spawn("tar", ["-tf", zipPath, "-v"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      proc.stdout?.on("data", chunk => {
        stdout += String(chunk).replace(/\r/g, "");
      });
      proc.on("error", () => resolve(0));
      proc.on("close", code => {
        if (code !== 0) {
          resolve(0);
          return;
        }
        const count = stdout
          .split("\n")
          .filter(line => line.trim())
          .length;
        resolve(count);
      });
    });

  const runExternalExtractor = (executable, args, displayName, options = {}) =>
    new Promise(resolve => {
      sendLog(`当前解压方式: ${displayName}`);
      sendProgress(5, `正在使用 ${displayName} 解压...`);

      let stderr = "";
      let spawnFailed = false;
      let lastPercent = 5;
      let lineBuffer = "";
      let processedEntries = 0;

      const proc = spawn(executable, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      proc.stdout?.on("data", chunk => {
        const text = String(chunk);

        const percentMatches = [...text.matchAll(/(\d{1,3})%/g)];
        if (percentMatches.length > 0) {
          const pct = Math.min(99, Math.max(5, Number(percentMatches[percentMatches.length - 1][1])));
          if (pct > lastPercent) {
            lastPercent = pct;
            sendProgress(pct, `正在使用 ${displayName} 解压...`);
          }
        }

        if (options.countOutputLines && options.entryCount > 0) {
          lineBuffer += text.replace(/\r/g, "");
          const lines = lineBuffer.split("\n");
          lineBuffer = lines.pop() || "";
          processedEntries += lines.filter(line => line.trim()).length;

          const pct = Math.min(99, Math.max(5, Math.round((processedEntries / options.entryCount) * 100)));
          if (pct > lastPercent) {
            lastPercent = pct;
            sendProgress(pct, `正在使用 ${displayName} 解压...`);
          }
        }
      });

      proc.stderr?.on("data", chunk => {
        stderr += String(chunk);
        if (stderr.length > 4096) stderr = stderr.slice(-4096);
      });

      proc.on("error", error => {
        spawnFailed = true;
        sendLog(`${displayName}启动失败: ${error.message}`);
        resolve({ success: false });
      });

      proc.on("close", code => {
        if (spawnFailed) return;
        if (code === 0) {
          sendProgress(100, "全部完成！");
          sendLog("─────────────────────────");
          sendSuccessDuration(displayName);
          sendLog(`解压完成！目标路径: ${destPath}`);
          resolve({ success: true });
          return;
        }

        sendLog(`${displayName}解压失败${stderr.trim() ? `: ${stderr.trim()}` : `（退出码: ${code}）`}`);
        resolve({ success: false });
      });
    });

  if (process.platform === "win32" && (extractMethod === "default" || extractMethod === "7za")) {
    let sevenZaPath = get7zaPath();

    if (sevenZaPath) {
      try {
        const stat = await fs.stat(sevenZaPath);
        if (!stat.isFile()) sevenZaPath = null;
      } catch {
        sevenZaPath = null;
      }
    }

    if (sevenZaPath) {
      const result = await runExternalExtractor(sevenZaPath, ["x", zipPath, `-o${destPath}`, "-y", "-bso1", "-bse1", "-bsp1"], "7za.exe");
      if (result.success) return { success: true, message: "解压完成。", destPath };
      if (extractMethod === "7za") return { success: false, message: "7za.exe 解压失败。" };
      sendLog("切换解压方式: tar.exe");
    } else if (extractMethod === "7za") {
      sendLog("未找到 7za.exe 可执行文件。");
      return { success: false, message: "未找到 7za.exe 可执行文件。" };
    } else {
      sendLog("未找到 7za.exe，切换解压方式: tar.exe");
    }
  }

  if (process.platform === "win32" && (extractMethod === "default" || extractMethod === "tar")) {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR;
    const tarCandidates = [systemRoot ? path.join(systemRoot, "System32", "tar.exe") : null, "tar.exe"].filter(Boolean);

    const entryCount = await countZipEntries();
    if (entryCount > 0) sendLog(`压缩包内条目数: ${entryCount}`);

    for (const tarPath of tarCandidates) {
      const result = await runExternalExtractor(tarPath, ["-xf", zipPath, "-C", destPath, "-v"], "tar.exe", { countOutputLines: true, entryCount });
      if (result.success) return { success: true, message: "解压完成。", destPath };
    }

    if (extractMethod === "tar") return { success: false, message: "tar.exe 解压失败。" };
    sendLog("切换解压方式: yauzl 内置解压");
  } else if (extractMethod === "tar") {
    sendLog("当前系统不支持 tar.exe。");
    return { success: false, message: "当前系统不支持 tar.exe。" };
  }

  sendLog("当前解压方式: yauzl 内置解压");
  sendProgress(1, "正在使用 yauzl 解压...");

  return new Promise(resolve => {
    yauzl.open(zipPath, { lazyEntries: true }, (error, zipfile) => {
      if (error) {
        sendLog(`打开 zip 失败: ${error.message}`);
        return resolve({ success: false, message: `打开 zip 失败: ${error.message}` });
      }

      const total = zipfile.entryCount;
      let done = 0;
      let failed = false;

      const ensureWritableParent = async filePath => {
        const parentPath = path.dirname(filePath);
        try {
          const parentStat = await fs.stat(parentPath);
          if (!parentStat.isDirectory()) {
            await fs.rm(parentPath, { recursive: true, force: true });
          }
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        await fs.mkdir(parentPath, { recursive: true });
      };

      const writeEntryWithRetry = (entry, filePath, attempt = 0) => new Promise((resolveWrite, rejectWrite) => {
        ensureWritableParent(filePath)
          .then(() => new Promise((resolveStream, rejectStream) => {
            zipfile.openReadStream(entry, (streamError, readStream) => {
              if (streamError) {
                rejectStream(streamError);
                return;
              }

              const writer = createWriteStream(filePath);
              readStream.pipe(writer);
              writer.on("finish", resolveStream);
              writer.on("error", rejectStream);
            });
          }))
          .then(resolveWrite)
          .catch(async writeError => {
            if (["ENOENT", "EISDIR", "ENOTDIR"].includes(writeError.code) && attempt < 2) {
              sendLog(`目标路径冲突 [${entry.fileName}]，正在修复并重试 (${attempt + 1}/3): ${writeError.code || writeError.message}`);
              sendLog(`目标完整路径: ${filePath}`);
              try {
                await wait(200 * (attempt + 1));
                await ensureWritableParent(filePath);
                await fs.rm(filePath, { force: true, recursive: true });
                writeEntryWithRetry(entry, filePath, attempt + 1).then(resolveWrite).catch(rejectWrite);
              } catch (repairError) {
                rejectWrite(repairError);
              }
              return;
            }
            if (["EBUSY", "EPERM"].includes(writeError.code) || /used by another process|being used/i.test(writeError.message)) {
              sendLog(`目标文件被其他进程占用，正在自动关闭目标版本目录下的进程: ${filePath}`);
              sendLog(`占用提示: ${writeError.code || "LOCKED"} ${writeError.message}`);

              if (attempt < 2) {
                const closed = await closeProcessesUnderRoot(destPath);
                sendLog(closed.closed > 0
                  ? `已自动关闭进程: ${closed.names.join("、")}`
                  : "未发现目标版本目录下的运行进程");
                await wait(500 * (attempt + 1));
                writeEntryWithRetry(entry, filePath, attempt + 1).then(resolveWrite).catch(rejectWrite);
                return;
              }
            }
            rejectWrite(writeError);
          });
      });

      sendLog(`共 ${total} 个条目，开始解压...`);
      zipfile.readEntry();

      zipfile.on("entry", entry => {
        const resolvedDest = path.resolve(destPath, entry.fileName);
        if (!resolvedDest.startsWith(path.resolve(destPath) + path.sep)) {
          failed = true;
          sendLog(`检测到非法压缩包路径，已停止: ${entry.fileName}`);
          zipfile.close();
          resolve({ success: false, message: "压缩包包含非法路径，解压已停止。" });
          return;
        }

        if (entry.fileName.endsWith("/")) {
          fs.mkdir(resolvedDest, { recursive: true })
            .catch(error => sendLog(`创建目录失败 [${entry.fileName}]: ${error.message}`))
            .finally(() => {
              done += 1;
              sendProgress((done / total) * 100, entry.fileName);
              zipfile.readEntry();
            });
          return;
        }

        fs.mkdir(path.dirname(resolvedDest), { recursive: true })
          .then(() => writeEntryWithRetry(entry, resolvedDest))
          .then(() => {
            done += 1;
            sendProgress((done / total) * 100, entry.fileName);
            zipfile.readEntry();
          })
          .catch(writeError => {
            failed = true;
            sendLog(`解压失败 [${entry.fileName}]: ${writeError.message}`);
            zipfile.close();
            resolve({ success: false, message: `解压失败: ${writeError.message}` });
          });
      });

      zipfile.on("end", () => {
        if (failed) return;
        sendProgress(100, "全部完成！");
        sendLog("─────────────────────────");
        sendSuccessDuration("yauzl 内置解压");
        sendLog(`解压完成！目标路径: ${destPath}`);
        resolve({ success: true, message: "解压完成。", destPath });
      });

      zipfile.on("error", zipError => {
        if (failed) return;
        failed = true;
        sendLog(`解压错误: ${zipError.message}`);
        resolve({ success: false, message: `解压错误: ${zipError.message}` });
      });
    });
  });
};

const closeProcessesUnderRoot = async targetRoot => {
  if (process.platform !== "win32" || !targetRoot) {
    return { closed: 0, names: [] };
  }

  const normalizedRoot = path.resolve(targetRoot).replace(/'/g, "''");
  const script = `
    $root = '${normalizedRoot}'
    $processes = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) }
    $names = @()
    foreach ($process in $processes) {
      try {
        $names += $process.Name
        Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
      } catch {}
    }
    $names | Select-Object -Unique | ConvertTo-Json -Compress
  `;

  return new Promise(resolve => {
    const proc = spawn("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    proc.stdout?.on("data", chunk => { stdout += String(chunk); });
    proc.stderr?.on("data", chunk => { stderr += String(chunk); });
    proc.on("error", error => resolve({ closed: 0, names: [], error }));
    proc.on("close", () => {
      try {
        const parsed = JSON.parse(stdout.trim() || "[]");
        const names = Array.isArray(parsed) ? parsed : [parsed];
        resolve({ closed: names.length, names: names.filter(Boolean), stderr });
      } catch {
        resolve({ closed: 0, names: [], stderr });
      }
    });
  });
};

module.exports = {
  closeProcessesUnderRoot,
  deleteVersionFolder,
  extractZip,
  launchExe,
  listZipFiles,
  replaceFirmwareFiles,
};
