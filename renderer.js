// ─── 版本浏览 DOM ─────────────────────────────────────────────────────────────
const rootPathEl = document.getElementById("rootPath");
const groupFiltersEl = document.getElementById("groupFilters");
const prefixFiltersEl = document.getElementById("prefixFilters");
const sortOrderFiltersEl = document.getElementById("sortOrderFilters");
const versionListEl = document.getElementById("versionList");
const searchInputEl = document.getElementById("searchInput");
const remarkVisibleToggleEl = document.getElementById("remarkVisibleToggle");
const versionStatusEl = document.getElementById("versionStatus");
const filtersPanelEl = document.getElementById("filtersPanel");
const filtersPreviewEl = document.getElementById("filtersPreview");
const toggleFiltersButton = document.getElementById("toggleFilters");
const selectRootButton = document.getElementById("selectRoot");
const refreshButton = document.getElementById("refresh");
const tabs = document.querySelectorAll(".tab");
const tabPanels = document.querySelectorAll(".tab-panel");
const brandEl = document.querySelector(".brand");
const deleteConfirmModalEl = document.getElementById("deleteConfirmModal");
const deleteModalMessageEl = document.getElementById("deleteModalMessage");
const deleteModalCancelButton = document.getElementById("deleteModalCancel");
const deleteModalConfirmButton = document.getElementById("deleteModalConfirm");
const removeOldVersionsButton = document.getElementById("removeOldVersions");
const deleteSelectedButton = document.getElementById("deleteSelected");
const clearDeleteSelectionButton = document.getElementById("clearDeleteSelection");
const clearDeleteLogButton = document.getElementById("clearDeleteLog");
const deleteSelectionHintEl = document.getElementById("deleteSelectionHint");
const deleteStatusEl = document.getElementById("deleteStatus");
const deleteVersionListEl = document.getElementById("deleteVersionList");
const deleteLogEl = document.getElementById("deleteLog");
const deleteProgressWrap = document.getElementById("deleteProgressWrap");
const deleteProgressFill = document.getElementById("deleteProgressFill");
const deleteProgressLabel = document.getElementById("deleteProgressLabel");

// ─── 文件替换 DOM ─────────────────────────────────────────────────────────────
const sourceFolderInput = document.getElementById("sourceFolderInput");
const sourceBrowseButton = document.getElementById("sourceBrowse");
const versionInput = document.getElementById("versionInput");
const runReplaceButton = document.getElementById("runReplace");
const replaceStatusEl = document.getElementById("replaceStatus");
const replaceLogEl = document.getElementById("replaceLog");

// ─── 组态解压 DOM ─────────────────────────────────────────────────────────────
const extractFolderInput = document.getElementById("extractFolderInput");
const extractBrowseButton = document.getElementById("extractBrowse");
const scanZipsButton = document.getElementById("scanZips");
const zipFileSelectEl = document.getElementById("zipFileSelect");
const extractDestHintEl = document.getElementById("extractDestHint");
const runExtractButton = document.getElementById("runExtract");
const extractStatusEl = document.getElementById("extractStatus");
const extractLogEl = document.getElementById("extractLog");
const extractProgressWrap = document.getElementById("extractProgressWrap");
const extractProgressFill = document.getElementById("extractProgressFill");
const extractProgressLabel = document.getElementById("extractProgressLabel");
const extractMethodSelectEl = document.getElementById("extractMethodSelect");

// ─── 状态 ─────────────────────────────────────────────────────────────────────
let currentRoot = null;
let groupedData = [];
let selectedGroup = null; // 单选：null 表示不限
let selectedPrefix = null; // 单选：null 表示不限
let searchKeyword = "";
let selectedTargetPrefix = null;
let selectedTargetExePath = null;
let selectedZipPath = null;
let deleteModalResolver = null;
let deleteSelection = new Set();
let versionSortOrder = "desc";
let areFiltersCollapsed = false;
let versionRemarks = {};
let isRemarkVisible = true;

const DEFAULT_SOURCE_FOLDER = "\\\\192.168.11.3\\xxx\\xxx\\xxx\\3-固件打包\\v3.38\\feature\\HMIS-10657-趋势图改原生\\3.38.10657.22";
const DEFAULT_VERSION = "3.39.10657.1";

// 持久化：防抖保存，避免每次按键都写磁盘
const SAVE_DELAY = 600;
const saveTimers = {};
const scheduleSave = (key, value) => {
  clearTimeout(saveTimers[key]);
  saveTimers[key] = setTimeout(() => electronAPI.storeSet(key, value), SAVE_DELAY);
};

const saveVersionFilters = () => {
  scheduleSave("versionSearchKeyword", searchKeyword);
  scheduleSave("versionSelectedPrefix", selectedPrefix || "");
  scheduleSave("versionSelectedGroup", selectedGroup || "");
  scheduleSave("versionSortOrder", versionSortOrder);
  scheduleSave("versionFiltersCollapsed", areFiltersCollapsed);
  scheduleSave("versionRemarkVisible", isRemarkVisible);
};

const HAIWELL_GUARD_PREFIX = "HaiwellGuard";
const PREFIX_ORDER = ["Scada", HAIWELL_GUARD_PREFIX, "Neutral", "JSCC", "其他"];
const compareVersionStrings = (left, right) => {
  const leftParts = String(left || "")
    .split(".")
    .map(part => Number(part) || 0);
  const rightParts = String(right || "")
    .split(".")
    .map(part => Number(part) || 0);

  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const leftPart = leftParts[index] || 0;
    const rightPart = rightParts[index] || 0;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }

  return 0;
};

const prefixClassName = prefix => {
  const normalized = (prefix || "其他").toLowerCase();
  if (normalized === "其他") return "other";
  return normalized.replace(/[^a-z0-9-]/g, "") || "other";
};

const compareBySortOrder = (leftValue, rightValue) => {
  const result = compareVersionStrings(leftValue, rightValue) || String(leftValue || "").localeCompare(String(rightValue || ""), "zh-CN");
  return versionSortOrder === "asc" ? result : -result;
};

const normalizeRemark = remark => String(remark || "").trim();

const extractRemarkFromPath = sourcePath => {
  if (!sourcePath) return "";

  const normalizedPath = String(sourcePath).replace(/\//g, "\\");
  const hmisMatch = normalizedPath.match(/(?:^|\\)(HMIS-\d+(?:[_-][^\\/:*?"<>|]+)+)(?=\\|$)/i);
  if (hmisMatch && hmisMatch[1]) return hmisMatch[1];

  const folderName = normalizedPath.split(/[/\\]/).filter(Boolean).pop() || "";
  if (/^HMIS[-_]/i.test(folderName)) return folderName;

  return "";
};

const saveVersionRemark = (folderPath, remark, options = {}) => {
  if (!folderPath) return false;

  const { override = true } = options;
  const trimmedRemark = normalizeRemark(remark);
  const currentRemark = normalizeRemark(versionRemarks[folderPath]);

  if (!override && currentRemark) return false;
  if (currentRemark === trimmedRemark) return false;

  const nextRemarks = { ...versionRemarks };
  if (trimmedRemark) {
    nextRemarks[folderPath] = trimmedRemark;
  } else {
    delete nextRemarks[folderPath];
  }

  versionRemarks = nextRemarks;
  electronAPI.storeSet("versionRemarks", versionRemarks);
  return true;
};

const getVersionRemark = folderPath => normalizeRemark(versionRemarks[folderPath]);

const getVisibleGroupedData = () =>
  groupedData
    .map(group => ({
      ...group,
      items: group.items.filter(item => {
        const prefix = item.prefix || "其他";
        if (selectedPrefix === HAIWELL_GUARD_PREFIX) return prefix === HAIWELL_GUARD_PREFIX;
        return prefix !== HAIWELL_GUARD_PREFIX;
      }).sort((left, right) => compareBySortOrder(left.version || left.label, right.version || right.label)),
    }))
    .filter(group => group.items.length > 0)
    .sort((left, right) => compareBySortOrder(left.group, right.group));

const updateFiltersPreview = () => {
  const previewParts = [];

  if (selectedPrefix) {
    previewParts.push(`前缀: ${selectedPrefix}`);
  }
  if (selectedGroup) {
    previewParts.push(`版本: ${selectedGroup}`);
  }
  if (searchKeyword.trim()) {
    previewParts.push(`关键词: ${searchKeyword.trim()}`);
  }
  previewParts.push(`备注: ${isRemarkVisible ? "显示" : "隐藏"}`);
  previewParts.push(`排序: ${versionSortOrder === "asc" ? "正序" : "倒序"}`);

  filtersPreviewEl.textContent = previewParts.length > 0 ? previewParts.join(" / ") : "当前未设置筛选";
  filtersPreviewEl.classList.toggle("is-visible", areFiltersCollapsed);
};

const updateFiltersCollapseState = () => {
  filtersPanelEl.classList.toggle("is-collapsed", areFiltersCollapsed);
  toggleFiltersButton.textContent = areFiltersCollapsed ? "展开筛选" : "收起筛选";
  toggleFiltersButton.setAttribute("aria-expanded", String(!areFiltersCollapsed));
  updateFiltersPreview();
};

const setDeleteProgress = (current, total) => {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  deleteProgressFill.style.width = `${pct}%`;
  deleteProgressLabel.textContent = `${pct}%  (${current} / ${total})`;
};

const updateDeleteControls = () => {
  const visibleItems = getFilteredItems();
  const visiblePathSet = new Set(visibleItems.map(item => item.folderPath));
  deleteSelection.forEach(folderPath => {
    if (!visiblePathSet.has(folderPath)) deleteSelection.delete(folderPath);
  });

  const selectedCount = deleteSelection.size;
  const totalCount = visibleItems.length;
  deleteSelectionHintEl.textContent = totalCount > 0
    ? `当前可操作 ${totalCount} 项，已勾选 ${selectedCount} 项。`
    : "当前无可删除版本。";
  removeOldVersionsButton.disabled = totalCount === 0;
  deleteSelectedButton.disabled = selectedCount === 0;
  if (clearDeleteSelectionButton) {
    clearDeleteSelectionButton.disabled = selectedCount === 0;
  }
};

const getNowTimeLabel = () => {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
};

const appendDeleteLog = text => {
  appendLog(deleteLogEl, `[${getNowTimeLabel()}] ${text}`);
};

const setDeleteStatus = (text, isError = false) => {
  deleteStatusEl.textContent = text;
  deleteStatusEl.classList.toggle("error", Boolean(isError));
};

const renderDeleteVersions = () => {
  deleteVersionListEl.innerHTML = "";
  const items = getFilteredItems();

  if (items.length === 0) {
    deleteVersionListEl.innerHTML = '<div class="empty">暂无匹配结果</div>';
    updateDeleteControls();
    return;
  }

  items.forEach(item => {
    const card = document.createElement("div");
    card.className = "version-item delete-mode";
    if (deleteSelection.has(item.folderPath)) card.classList.add("is-selected");

    const checkboxLabel = document.createElement("label");
    checkboxLabel.className = "version-select";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = deleteSelection.has(item.folderPath);
    checkbox.addEventListener("change", () => toggleDeleteSelection(item.folderPath));

    const checkboxText = document.createElement("span");
    checkboxText.textContent = "删除";

    checkboxLabel.appendChild(checkbox);
    checkboxLabel.appendChild(checkboxText);
    card.appendChild(checkboxLabel);

    const prefixLabel = item.prefix || "其他";
    const prefix = document.createElement("span");
    prefix.className = `prefix-tag prefix-${prefixClassName(prefixLabel)}`;
    prefix.textContent = prefixLabel;

    const info = document.createElement("div");
    info.className = "info";
    info.textContent = item.label;

    const groupTag = document.createElement("span");
    groupTag.className = "group-tag";
    groupTag.textContent = item.group;

    const tags = document.createElement("div");
    tags.className = "tags";
    tags.appendChild(prefix);
    tags.appendChild(groupTag);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.appendChild(tags);
    meta.appendChild(info);

    card.appendChild(meta);
    deleteVersionListEl.appendChild(card);
  });

  updateDeleteControls();
};

const getFilteredItems = () => {
  const keyword = searchKeyword.trim().toLowerCase();
  let items = getVisibleGroupedData().flatMap(group => group.items);

  if (selectedPrefix !== null) {
    items = items.filter(item => (item.prefix || "其他") === selectedPrefix);
  }
  if (selectedGroup !== null) {
    items = items.filter(item => item.group === selectedGroup);
  }
  if (keyword) {
    items = items.filter(item => {
      const remark = getVersionRemark(item.folderPath);
      const haystack = `${item.label} ${item.version || ""} ${item.group} ${item.prefix || ""} ${remark}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }

  return items;
};

const toggleDeleteSelection = folderPath => {
  if (!folderPath) return;

  if (deleteSelection.has(folderPath)) {
    deleteSelection.delete(folderPath);
  } else {
    deleteSelection.add(folderPath);
  }

  updateDeleteControls();
  renderDeleteVersions();
};

const collectOldVersionCandidates = items => {
  const versionBuckets = new Map();

  items.forEach(item => {
    const versionParts = String(item.version || "").split(".");
    if (versionParts.length < 3) return;
    const thirdPart = Number(versionParts[2]);
    if (!Number.isFinite(thirdPart) || thirdPart <= 1000) return;

    const familyKey = `${item.prefix || "其他"}:${versionParts[0]}.${versionParts[2]}`;
    if (!versionBuckets.has(familyKey)) {
      versionBuckets.set(familyKey, []);
    }
    versionBuckets.get(familyKey).push(item);
  });

  const candidates = [];
  versionBuckets.forEach(bucketItems => {
    if (bucketItems.length < 2) return;

    const sortedItems = [...bucketItems].sort((left, right) => compareVersionStrings(left.version, right.version));
    candidates.push(...sortedItems.slice(0, -1));
  });

  return candidates;
};

const runDeleteBatch = async ({ items, actionLabel }) => {
  if (items.length === 0) {
    setDeleteStatus(`${actionLabel}没有可删除的版本。`);
    appendDeleteLog(`${actionLabel}结束：没有可删除的版本。`);
    return;
  }

  const versionList = items.map(item => `- ${item.label || item.version || item.folderPath}`).join("\n");
  appendDeleteLog(`${actionLabel}开始，目标 ${items.length} 项。`);
  const confirmed = await openDeleteConfirmModal(
    `将永久删除 ${actionLabel}${items.length} 个版本目录，此操作不可恢复。\n${versionList}`
  );
  if (!confirmed) {
    appendDeleteLog(`${actionLabel}已取消。`);
    return;
  }

  deleteProgressWrap.style.display = "flex";
  setDeleteProgress(0, items.length);
  setDeleteStatus(`${actionLabel}中...`);
  removeOldVersionsButton.disabled = true;
  deleteSelectedButton.disabled = true;
  if (clearDeleteSelectionButton) clearDeleteSelectionButton.disabled = true;

  let successCount = 0;
  const failedItems = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    try {
      const result = await electronAPI.deleteVersionFolder(item.folderPath);
      if (result.success) {
        successCount += 1;
        appendDeleteLog(`删除成功: ${item.label || item.folderPath} (${result.message || "完成"})`);
      } else {
        failedItems.push(`${item.label || item.folderPath}: ${result.message}`);
        appendDeleteLog(`删除失败: ${item.label || item.folderPath} (${result.message})`);
      }
    } catch (error) {
      failedItems.push(`${item.label || item.folderPath}: ${error.message}`);
      appendDeleteLog(`删除异常: ${item.label || item.folderPath} (${error.message})`);
    }
    setDeleteProgress(index + 1, items.length);
  }

  if (failedItems.length > 0) {
    setDeleteStatus(`${actionLabel}完成，成功 ${successCount} 项，失败 ${failedItems.length} 项。`, true);
    appendDeleteLog(`${actionLabel}完成：成功 ${successCount} 项，失败 ${failedItems.length} 项。`);
  } else {
    setDeleteStatus(`${actionLabel}完成，共删除 ${successCount} 项。`);
    appendDeleteLog(`${actionLabel}完成：共删除 ${successCount} 项。`);
  }

  deleteSelection = new Set();
  await refreshData();
  updateDeleteControls();
};

const closeDeleteConfirmModal = confirmed => {
  deleteConfirmModalEl.classList.remove("is-open");
  deleteConfirmModalEl.setAttribute("aria-hidden", "true");
  if (deleteModalResolver) {
    deleteModalResolver(confirmed);
    deleteModalResolver = null;
  }
};

const openDeleteConfirmModal = message => {
  deleteModalMessageEl.textContent = message;
  deleteConfirmModalEl.classList.add("is-open");
  deleteConfirmModalEl.setAttribute("aria-hidden", "false");
  deleteModalConfirmButton.focus();
  return new Promise(resolve => {
    deleteModalResolver = resolve;
  });
};

deleteModalCancelButton.addEventListener("click", () => closeDeleteConfirmModal(false));
deleteModalConfirmButton.addEventListener("click", () => closeDeleteConfirmModal(true));
deleteConfirmModalEl.addEventListener("click", event => {
  if (event.target === deleteConfirmModalEl) closeDeleteConfirmModal(false);
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && deleteConfirmModalEl.classList.contains("is-open")) {
    closeDeleteConfirmModal(false);
  }
});

// ─── 版本浏览渲染 ─────────────────────────────────────────────────────────────

const renderGroups = () => {
  groupFiltersEl.innerHTML = "";
  const visibleGroups = getVisibleGroupedData();
  if (visibleGroups.length === 0) {
    groupFiltersEl.innerHTML = '<div class="empty">暂无可用版本</div>';
    return;
  }
  visibleGroups.forEach(group => {
    const wrapper = document.createElement("label");
    wrapper.className = "group-filter";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "groupFilter";
    radio.checked = selectedGroup === group.group;
    radio.addEventListener("change", () => {
      selectedGroup = group.group;
      saveVersionFilters();
      renderVersions();
      renderDeleteVersions();
    });

    const text = document.createElement("span");
    text.textContent = group.group;

    wrapper.appendChild(radio);
    wrapper.appendChild(text);
    groupFiltersEl.appendChild(wrapper);
  });
};

const renderPrefixes = () => {
  prefixFiltersEl.innerHTML = "";

  const prefixes = new Set();
  groupedData.forEach(group => {
    group.items.forEach(item => prefixes.add(item.prefix || "其他"));
  });

  const sortedPrefixes = Array.from(prefixes).sort((a, b) => {
    const indexA = PREFIX_ORDER.indexOf(a);
    const indexB = PREFIX_ORDER.indexOf(b);
    if (indexA !== -1 || indexB !== -1) {
      return (indexA === -1 ? Number.MAX_SAFE_INTEGER : indexA) - (indexB === -1 ? Number.MAX_SAFE_INTEGER : indexB);
    }
    return a.localeCompare(b, "zh-CN");
  });

  if (sortedPrefixes.length === 0) {
    const emptyEl = document.createElement("div");
    emptyEl.className = "empty";
    emptyEl.textContent = "暂无前缀";
    prefixFiltersEl.appendChild(emptyEl);
    return;
  }

  sortedPrefixes.forEach(prefix => {
    const wrapper = document.createElement("label");
    wrapper.className = "prefix-filter";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "prefixFilter";
    radio.checked = selectedPrefix === prefix;
    radio.addEventListener("change", () => {
      selectedPrefix = prefix;
      // 切换前缀时重置版本组选择
      selectedGroup = null;
      saveVersionFilters();
      renderGroups();
      renderVersions();
      renderDeleteVersions();
    });

    const text = document.createElement("span");
    text.textContent = prefix;

    wrapper.appendChild(radio);
    wrapper.appendChild(text);
    prefixFiltersEl.appendChild(wrapper);
  });
};

const renderVersions = () => {
  versionListEl.innerHTML = "";
  const items = getFilteredItems();

  if (items.length === 0) {
    versionListEl.innerHTML = '<div class="empty">暂无匹配结果</div>';
    return;
  }

  items.forEach(item => {
    const card = document.createElement("div");
    card.className = "version-item";

    const prefixLabel = item.prefix || "其他";
    const prefix = document.createElement("span");
    prefix.className = `prefix-tag prefix-${prefixClassName(prefixLabel)}`;
    prefix.textContent = prefixLabel;

    const info = document.createElement("div");
    info.className = "info";
    info.textContent = item.label;

    const groupTag = document.createElement("span");
    groupTag.className = "group-tag";
    groupTag.textContent = item.group;

    const tags = document.createElement("div");
    tags.className = "tags";
    tags.appendChild(prefix);
    tags.appendChild(groupTag);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.appendChild(tags);
    meta.appendChild(info);

    const remarkField = document.createElement("div");
    remarkField.className = "remark-field";

    const remarkLabel = document.createElement("span");
    remarkLabel.className = "remark-label";
    remarkLabel.textContent = "备注";

    const remarkText = document.createElement("span");
    remarkText.className = "remark-text";

    const syncRemarkText = value => {
      const trimmed = normalizeRemark(value);
      remarkText.textContent = trimmed || "无";
      remarkText.classList.toggle("is-empty", !trimmed);
    };

    const remarkInput = document.createElement("textarea");
    remarkInput.className = "remark-input";
    remarkInput.placeholder = "输入备注";
    remarkInput.rows = 1;
    remarkInput.value = getVersionRemark(item.folderPath);
    remarkInput.style.display = "none";

    syncRemarkText(remarkInput.value);

    const remarkEditButton = document.createElement("button");
    remarkEditButton.className = "ghost small";
    remarkEditButton.type = "button";
    remarkEditButton.textContent = "编辑";

    const remarkSaveButton = document.createElement("button");
    remarkSaveButton.className = "ghost small";
    remarkSaveButton.type = "button";
    remarkSaveButton.textContent = "保存";

    const remarkCancelButton = document.createElement("button");
    remarkCancelButton.className = "ghost small";
    remarkCancelButton.type = "button";
    remarkCancelButton.textContent = "取消";

    const remarkEditActions = document.createElement("div");
    remarkEditActions.className = "remark-edit-actions";
    remarkEditActions.style.display = "none";
    remarkEditActions.appendChild(remarkSaveButton);
    remarkEditActions.appendChild(remarkCancelButton);

    const setRemarkEditMode = isEditing => {
      remarkText.style.display = isEditing ? "none" : "inline";
      remarkInput.style.display = isEditing ? "block" : "none";
      remarkEditButton.style.display = isEditing ? "none" : "inline-block";
      remarkEditActions.style.display = isEditing ? "flex" : "none";
    };

    const commitRemark = () => {
      const changed = saveVersionRemark(item.folderPath, remarkInput.value);
      syncRemarkText(remarkInput.value);
      setRemarkEditMode(false);
      if (changed) {
        versionStatusEl.textContent = `备注已保存：${item.label}`;
      }
    };

    const cancelRemarkEdit = () => {
      remarkInput.value = getVersionRemark(item.folderPath);
      syncRemarkText(remarkInput.value);
      setRemarkEditMode(false);
    };

    remarkInput.addEventListener("keydown", event => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        commitRemark();
      }
      if (event.key === "Escape") {
        event.preventDefault();
        cancelRemarkEdit();
      }
    });
    remarkEditButton.addEventListener("click", () => {
      setRemarkEditMode(true);
      remarkInput.focus();
      remarkInput.select();
    });
    remarkSaveButton.addEventListener("click", commitRemark);
    remarkCancelButton.addEventListener("click", cancelRemarkEdit);

    remarkField.appendChild(remarkLabel);
    remarkField.appendChild(remarkText);
    remarkField.appendChild(remarkInput);
    remarkField.appendChild(remarkEditButton);
    remarkField.appendChild(remarkEditActions);
    remarkField.style.display = isRemarkVisible ? "flex" : "none";
    meta.appendChild(remarkField);

    const openButton = document.createElement("button");
    openButton.className = "primary";
    openButton.textContent = "打开";
    openButton.addEventListener("click", async () => {
      openButton.disabled = true;
      openButton.textContent = "正在打开...";
      const result = await electronAPI.launchExe(item.exePath);
      const success = typeof result === "object" ? result.success : result;
      openButton.disabled = false;
      openButton.textContent = success ? "已打开" : "打开失败";
      openButton.title = typeof result === "object" ? result.message : "";
      window.setTimeout(() => {
        openButton.textContent = "打开";
      }, 2500);
    });

    const selectButton = document.createElement("button");
    selectButton.className = "ghost";
    selectButton.textContent = "替换";
    selectButton.addEventListener("click", () => {
      const targetVersion = item.version || item.label;
      versionInput.value = targetVersion;
      selectedTargetPrefix = item.prefix || null;
      selectedTargetExePath = item.exePath || null;
      replaceStatusEl.textContent = `已选择目标版本：${targetVersion}`;
      replaceStatusEl.classList.remove("error");
      setActiveTab("replace");
    });

    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.appendChild(openButton);
    actions.appendChild(selectButton);

    card.appendChild(meta);
    card.appendChild(actions);
    versionListEl.appendChild(card);
  });
};

// 更新解压目标提示
const updateExtractDestHint = () => {
  if (currentRoot && selectedZipPath) {
    const zipName = selectedZipPath
      .split(/[/\\]/)
      .pop()
      .replace(/\.zip$/i, "");
    const destPath = `${currentRoot}\\${zipName}`;
    extractDestHintEl.textContent = `将解压到: ${destPath}`;
    runExtractButton.disabled = false;
  } else if (!currentRoot) {
    extractDestHintEl.textContent = "请先在版本浏览页选择根目录路径。";
    runExtractButton.disabled = true;
  } else {
    extractDestHintEl.textContent = "请先选择要解压的 zip 文件。";
    runExtractButton.disabled = true;
  }
};

const refreshData = async () => {
  if (!currentRoot) {
    const stored = await electronAPI.storeGetAll();
    currentRoot = stored.rootPath || (await electronAPI.defaultRoot());
    rootPathEl.textContent = currentRoot;
  }

  groupedData = await electronAPI.scanRoot(currentRoot);

  const validFolderPaths = new Set(groupedData.flatMap(group => group.items.map(item => item.folderPath)).filter(Boolean));
  const staleRemarkKeys = Object.keys(versionRemarks).filter(folderPath => !validFolderPaths.has(folderPath));
  if (staleRemarkKeys.length > 0) {
    const nextRemarks = { ...versionRemarks };
    staleRemarkKeys.forEach(folderPath => delete nextRemarks[folderPath]);
    versionRemarks = nextRemarks;
    electronAPI.storeSet("versionRemarks", versionRemarks);
  }

  const availablePrefixes = new Set();
  const availableGroups = new Set();
  getVisibleGroupedData().forEach(group => {
    availableGroups.add(group.group);
    group.items.forEach(item => availablePrefixes.add(item.prefix || "其他"));
  });
  const hasHaiwellGuard = groupedData.some(group =>
    group.items.some(item => (item.prefix || "其他") === HAIWELL_GUARD_PREFIX)
  );
  if (hasHaiwellGuard) {
    availablePrefixes.add(HAIWELL_GUARD_PREFIX);
  }

  let filtersChanged = false;
  if (selectedPrefix !== null && !availablePrefixes.has(selectedPrefix)) {
    selectedPrefix = null;
    filtersChanged = true;
  }
  if (selectedGroup !== null && !availableGroups.has(selectedGroup)) {
    selectedGroup = null;
    filtersChanged = true;
  }

  if (filtersChanged) {
    saveVersionFilters();
  }

  updateFiltersPreview();
  renderGroups();
  renderPrefixes();
  renderVersions();
  renderDeleteVersions();
  updateExtractDestHint();
};

// ─── 版本浏览事件 ─────────────────────────────────────────────────────────────

const clearFiltersButton = document.getElementById("clearFilters");

selectRootButton.addEventListener("click", async () => {
  const selected = await electronAPI.selectRoot(currentRoot || rootPathEl.textContent);
  if (selected) {
    currentRoot = selected;
    rootPathEl.textContent = selected;
    electronAPI.storeSet("rootPath", selected);
    await refreshData();
    updateExtractDestHint();
  }
});

clearFiltersButton.addEventListener("click", () => {
  selectedPrefix = null;
  selectedGroup = null;
  searchKeyword = "";
  isRemarkVisible = true;
  searchInputEl.value = "";
  if (remarkVisibleToggleEl) remarkVisibleToggleEl.checked = true;
  saveVersionFilters();
  updateFiltersPreview();
  renderPrefixes();
  renderGroups();
  renderVersions();
  renderDeleteVersions();
});

refreshButton.addEventListener("click", async () => {
  await refreshData();
});

toggleFiltersButton.addEventListener("click", () => {
  areFiltersCollapsed = !areFiltersCollapsed;
  scheduleSave("versionFiltersCollapsed", areFiltersCollapsed);
  updateFiltersCollapseState();
});

removeOldVersionsButton.addEventListener("click", async () => {
  const candidates = collectOldVersionCandidates(getFilteredItems());
  await runDeleteBatch({
    items: candidates,
    actionLabel: "同版本旧版本删除",
  });
});

deleteSelectedButton.addEventListener("click", async () => {
  const selectedItems = getFilteredItems().filter(item => deleteSelection.has(item.folderPath));
  await runDeleteBatch({
    items: selectedItems,
    actionLabel: "批量删除",
  });
});

if (clearDeleteSelectionButton) {
  clearDeleteSelectionButton.addEventListener("click", () => {
    deleteSelection = new Set();
    setDeleteStatus("已清空勾选项。", false);
    appendDeleteLog("手动清空勾选项。");
    renderDeleteVersions();
  });
}

if (clearDeleteLogButton) {
  clearDeleteLogButton.addEventListener("click", () => {
    deleteLogEl.textContent = "等待执行...";
  });
}

searchInputEl.addEventListener("input", event => {
  searchKeyword = event.target.value || "";
  saveVersionFilters();
  updateFiltersPreview();
  renderVersions();
  renderDeleteVersions();
});

sortOrderFiltersEl.addEventListener("change", event => {
  if (!event.target || event.target.name !== "sortOrderFilter") return;

  const nextOrder = event.target.value === "asc" ? "asc" : "desc";
  if (versionSortOrder === nextOrder) return;

  versionSortOrder = nextOrder;
  saveVersionFilters();
  updateFiltersPreview();
  renderGroups();
  renderPrefixes();
  renderVersions();
  renderDeleteVersions();
});

if (remarkVisibleToggleEl) {
  remarkVisibleToggleEl.addEventListener("change", event => {
    isRemarkVisible = Boolean(event.target.checked);
    saveVersionFilters();
    updateFiltersPreview();
    renderVersions();
  });
}

const setActiveTab = targetTab => {
  tabs.forEach(tab => {
    tab.classList.toggle("is-active", tab.dataset.tab === targetTab);
  });
  tabPanels.forEach(panel => {
    panel.classList.toggle("active", panel.id === `tab${targetTab[0].toUpperCase()}${targetTab.slice(1)}`);
  });
};

tabs.forEach(tab => {
  tab.addEventListener("click", () => {
    setActiveTab(tab.dataset.tab);
    if (tab.dataset.tab === "extract") updateExtractDestHint();
    if (tab.dataset.tab === "versions" || tab.dataset.tab === "delete") refreshData();
  });
});

// ─── 文件替换事件 ─────────────────────────────────────────────────────────────

sourceFolderInput.value = DEFAULT_SOURCE_FOLDER;
versionInput.value = DEFAULT_VERSION;

// 输入变化时持久化保存（防抖）
sourceFolderInput.addEventListener("input", () => scheduleSave("sourceFolder", sourceFolderInput.value));
versionInput.addEventListener("input", () => {
  // 手动输入版本号后，不再沿用列表“替换”按钮记录的目标程序/前缀。
  // 否则 exePath 会优先解析目标目录，手动修改版本号看似生效但实际不会切换目录。
  selectedTargetPrefix = null;
  selectedTargetExePath = null;
  replaceStatusEl.textContent = "";
  replaceStatusEl.classList.remove("error");
  scheduleSave("version", versionInput.value);
});

sourceBrowseButton.addEventListener("click", async () => {
  const selected = await electronAPI.selectFolder(sourceFolderInput.value.trim());
  if (selected) {
    sourceFolderInput.value = selected;
    electronAPI.storeSet("sourceFolder", selected);
  }
});

// ─── 日志追加工具（两个面板通用）─────────────────────────────────────────────
const MAX_LOG_LINES = 500;

const appendLog = (el, text) => {
  el.insertAdjacentText("afterbegin", text + "\n");

  // 超出上限时裁掉尾部
  const lines = el.textContent.split("\n");
  if (lines.length > MAX_LOG_LINES + 50) {
    el.textContent = lines.slice(0, MAX_LOG_LINES).join("\n");
  }
};

// 注册实时日志监听（只注册一次）
electronAPI.onReplaceLog(msg => {
  appendLog(replaceLogEl, msg);
});

runReplaceButton.addEventListener("click", async () => {
  const sourceFolder = sourceFolderInput.value.trim() || DEFAULT_SOURCE_FOLDER;
  const version = versionInput.value.trim() || DEFAULT_VERSION;

  replaceStatusEl.textContent = "正在执行...";
  replaceStatusEl.classList.remove("error");
  runReplaceButton.disabled = true;
  replaceLogEl.textContent = "";

  try {
    const result = await electronAPI.replaceFirmwareFiles({
      sourceFolder,
      version,
      targetPrefix: selectedTargetPrefix,
      exePath: selectedTargetExePath,
    });
    replaceStatusEl.textContent = result.message || (result.success ? "执行完成" : "执行失败");
    replaceStatusEl.classList.toggle("error", !result.success);
  } catch (error) {
    replaceStatusEl.textContent = "执行失败";
    replaceStatusEl.classList.add("error");
    appendLog(replaceLogEl, `执行失败: ${error.message}`);
  } finally {
    runReplaceButton.disabled = false;
  }
});

// ─── 组态解压事件 ─────────────────────────────────────────────────────────────

// 设置进度条
const setExtractProgress = (current, total) => {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  extractProgressFill.style.width = `${pct}%`;
  extractProgressLabel.textContent = `${pct}%  (${current} / ${total})`;
};

// 扫描并填充下拉框
const scanAndRenderZips = async () => {
  const folderPath = extractFolderInput.value.trim();
  zipFileSelectEl.innerHTML = "";
  selectedZipPath = null;
  updateExtractDestHint();

  if (!folderPath) {
    zipFileSelectEl.innerHTML = '<option value="">-- 请先输入文件夹路径 --</option>';
    zipFileSelectEl.disabled = true;
    return;
  }

  zipFileSelectEl.innerHTML = '<option value="">正在扫描...</option>';
  zipFileSelectEl.disabled = true;

  const result = await electronAPI.listZipFiles(folderPath);

  if (result.error) {
    zipFileSelectEl.innerHTML = `<option value="">扫描失败: ${result.error}</option>`;
    return;
  }

  if (!result.files || result.files.length === 0) {
    zipFileSelectEl.innerHTML = '<option value="">未找到 zip 文件</option>';
    return;
  }

  zipFileSelectEl.innerHTML = '<option value="">-- 请选择 zip 文件 --</option>';
  result.files.forEach(file => {
    const opt = document.createElement("option");
    opt.value = file.filePath;
    opt.textContent = file.name;
    zipFileSelectEl.appendChild(opt);
  });
  zipFileSelectEl.disabled = false;
};

// 下拉框选择变化
zipFileSelectEl.addEventListener("change", () => {
  selectedZipPath = zipFileSelectEl.value || null;
  updateExtractDestHint();
});

extractBrowseButton.addEventListener("click", async () => {
  const selected = await electronAPI.selectExtractFolder(extractFolderInput.value.trim());
  if (selected) {
    extractFolderInput.value = selected;
    electronAPI.storeSet("extractFolder", selected);
    await scanAndRenderZips();
  }
});

scanZipsButton.addEventListener("click", async () => {
  electronAPI.storeSet("extractFolder", extractFolderInput.value);
  await scanAndRenderZips();
});

extractFolderInput.addEventListener("input", () => scheduleSave("extractFolder", extractFolderInput.value));

extractFolderInput.addEventListener("keydown", async event => {
  if (event.key === "Enter") await scanAndRenderZips();
});

// 注册实时日志监听（只注册一次）
// 进度行格式: PROGRESS:当前百分比/100:描述文字
electronAPI.onExtractLog(msg => {
  if (msg.startsWith("PROGRESS:")) {
    const body = msg.slice("PROGRESS:".length);
    const slashIdx = body.indexOf("/");
    const colonIdx = body.indexOf(":", slashIdx);
    const pct = parseInt(body.slice(0, slashIdx), 10);
    const label = colonIdx !== -1 ? body.slice(colonIdx + 1) : "";
    setExtractProgress(pct, 100);
    // if (label) extractStatusEl.textContent = label;
  } else {
    appendLog(extractLogEl, msg);
  }
});

runExtractButton.addEventListener("click", async () => {
  if (!selectedZipPath) {
    extractStatusEl.textContent = "请先选择要解压的 zip 文件。";
    extractStatusEl.classList.add("error");
    return;
  }
  if (!currentRoot) {
    extractStatusEl.textContent = "请先在版本浏览页选择根目录路径。";
    extractStatusEl.classList.add("error");
    return;
  }

  extractStatusEl.textContent = "准备中...";
  extractStatusEl.classList.remove("error");
  runExtractButton.disabled = true;

  extractLogEl.textContent = "";
  setExtractProgress(0, 100);
  extractProgressWrap.style.display = "flex";

  try {
    const result = await electronAPI.extractZip({
      zipPath: selectedZipPath,
      targetRoot: currentRoot,
      extractMethod: extractMethodSelectEl.value,
    });
    extractStatusEl.textContent = result.message || (result.success ? "解压完成" : "解压失败");
    extractStatusEl.classList.toggle("error", !result.success);
    if (result.success) {
      const autoRemark = extractRemarkFromPath(extractFolderInput.value) || extractRemarkFromPath(selectedZipPath);
      if (autoRemark && result.destPath) {
        const applied = saveVersionRemark(result.destPath, autoRemark, { override: false });
        if (applied) {
          appendLog(extractLogEl, `已自动写入备注: ${autoRemark}`);
        }
      }
      await refreshData();
      setExtractProgress(1, 1);
    }
  } catch (error) {
    extractStatusEl.textContent = "解压失败";
    extractStatusEl.classList.add("error");
    appendLog(extractLogEl, `解压失败: ${error.message}`);
  } finally {
    runExtractButton.disabled = false;
  }
});

// ─── 初始化：从持久化存储回显所有输入框 ─────────────────────────────────────

(async () => {
  const stored = await electronAPI.storeGetAll();

  try {
    const appVersion = await electronAPI.getAppVersion();
    if (brandEl) {
      brandEl.textContent = `v${appVersion}`;
    }
  } catch {
  }

  // 文件替换
  sourceFolderInput.value = stored.sourceFolder || DEFAULT_SOURCE_FOLDER;
  versionInput.value = stored.version || DEFAULT_VERSION;

  // 版本筛选
  searchKeyword = stored.versionSearchKeyword || "";
  selectedPrefix = stored.versionSelectedPrefix || null;
  selectedGroup = stored.versionSelectedGroup || null;
  versionSortOrder = stored.versionSortOrder === "asc" ? "asc" : "desc";
  areFiltersCollapsed = Boolean(stored.versionFiltersCollapsed);
  versionRemarks = stored.versionRemarks && typeof stored.versionRemarks === "object" ? stored.versionRemarks : {};
  isRemarkVisible = stored.versionRemarkVisible !== false;
  searchInputEl.value = searchKeyword;
  if (remarkVisibleToggleEl) {
    remarkVisibleToggleEl.checked = isRemarkVisible;
  }
  sortOrderFiltersEl.querySelectorAll('input[name="sortOrderFilter"]').forEach(radio => {
    radio.checked = radio.value === versionSortOrder;
  });

  // 组态解压
  if (stored.extractFolder) {
    extractFolderInput.value = stored.extractFolder;
  }

  // 版本浏览 rootPath（refreshData 内部会读 stored.rootPath）
  if (stored.rootPath) {
    currentRoot = stored.rootPath;
    rootPathEl.textContent = stored.rootPath;
  }

  if (extractMethodSelectEl) {
    extractMethodSelectEl.value = stored.extractMethod || "default";
  }

  updateFiltersPreview();
  updateFiltersCollapseState();
  updateDeleteControls();

  await refreshData();

  // 如果上次有 extractFolder，自动扫描一次
  if (stored.extractFolder) {
    await scanAndRenderZips();
  }
})();

extractMethodSelectEl.addEventListener("change", () => {
  electronAPI.storeSet("extractMethod", extractMethodSelectEl.value);
});
