import fs from "fs";
import path from "path";
import os from "os";
import { BrowserWindow, ipcMain } from "electron";
import { IpcType } from "@/models/IpcResponse";
import { createRecord, findDuplicateRecordForPending } from "@/db/Database";
import { cloudSyncFolder, cloudSyncRoot, onCloudSyncCompleted } from "./CloudSync";
import { logError } from "./Log";
import { syncMobileAuxFiles } from "./MobileAuxSync";

import { PendingBillItem, PendingBillTombstone, PendingBillsPayload } from "@/models/PendingBill";

const PENDING_FILE = "record-pending-bills.json";
const SCENE_FILE = "record-scene-records.json";
const TOMBSTONE_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
let watchers: fs.FSWatcher[] = [];
let broadcastTimer: NodeJS.Timeout | null = null;
let listenersRegistered = false;
let watchedSignature = "";

interface SceneProcessedMark {
    id: string;
    processedAt: string;
}

interface SceneFileData {
    version: number;
    records: any[];
    tombstones: PendingBillTombstone[];
    processed: SceneProcessedMark[];
}

function uniqueDirs(): string[] {
    const home = os.homedir();
    const dirs = new Set<string>();
    const folder = cloudSyncFolder(false);
    const root = cloudSyncRoot();
    const candidates = [
        folder,
        root,
        folder ? path.dirname(folder) : "",
        path.join(home, "Desktop"),
        path.join(home, "Desktop", "记账清单"),
        path.join(home, "Documents", "记账清单"),
        path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "记账清单"),
    ];
    for (const dir of candidates) {
        if (!dir) {
            continue;
        }
        try {
            if (fs.statSync(dir).isDirectory()) {
                dirs.add(path.resolve(dir));
            }
        } catch (error) {
            continue;
        }
    }
    return Array.from(dirs);
}

function findSyncFile(fileName: string): string {
    let newest = "";
    let newestTime = 0;
    for (const dir of uniqueDirs()) {
        const file = path.join(dir, fileName);
        try {
            const stat = fs.statSync(file);
            if (stat.isFile() && stat.mtimeMs >= newestTime) {
                newest = file;
                newestTime = stat.mtimeMs;
            }
        } catch (error) {
            continue;
        }
    }
    if (newest) {
        return newest;
    }
    const root = cloudSyncRoot() || cloudSyncFolder(false) || path.join(os.homedir(), "Desktop");
    return path.join(root, fileName);
}

function findPendingFile(): string {
    return findSyncFile(PENDING_FILE);
}

function findSceneFile(): string {
    return findSyncFile(SCENE_FILE);
}

function timeOf(value: string): number {
    const timestamp = Date.parse(value);
    return isNaN(timestamp) ? 0 : timestamp;
}

function normalizeItem(raw: any, source?: "pending" | "scene"): PendingBillItem | null {
    if (!raw || !raw.id) {
        return null;
    }
    const typeRaw = raw.typeRaw === "income" || raw.typeRaw === "收入" ? "income" : "expense";
    const itemSource = source || (raw.source === "scene" ? "scene" : "pending");
    return {
        id: String(raw.id),
        date: String(raw.date || new Date().toISOString()),
        amount: Number(raw.amount) || 0,
        typeRaw,
        category: String(raw.category || ""),
        subCategory: String(raw.subCategory || ""),
        remark: String(raw.remark || ""),
        createdAt: String(raw.createdAt || raw.updatedAt || new Date().toISOString()),
        updatedAt: String(raw.updatedAt || raw.createdAt || new Date().toISOString()),
        source: itemSource,
        sceneRecordId: raw.sceneRecordId ? String(raw.sceneRecordId) : undefined,
    };
}

function normalizeTombstones(raw: any): PendingBillTombstone[] {
    const stones: PendingBillTombstone[] = [];
    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (!item || !item.id) {
                continue;
            }
            const deletedAt = String(item.deletedAt || new Date().toISOString());
            if (Date.now() - timeOf(deletedAt) <= TOMBSTONE_KEEP_MS) {
                stones.push({ id: String(item.id), deletedAt });
            }
        }
    }
    return stones;
}

function normalizePayload(raw: any): PendingBillsPayload {
    const items: PendingBillItem[] = [];
    if (raw && Array.isArray(raw.items)) {
        for (const item of raw.items) {
            const normalized = normalizeItem(item);
            if (normalized) {
                items.push(normalized);
            }
        }
    }
    return { version: 1, items, tombstones: normalizeTombstones(raw && raw.tombstones) };
}

function minuteKey(value: string): string {
    const timestamp = timeOf(value);
    if (!timestamp) {
        return value.slice(0, 16);
    }
    const date = new Date(timestamp);
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fingerprint(item: PendingBillItem): string {
    return [
        minuteKey(item.date),
        Math.round(item.amount * 100) / 100,
        item.typeRaw,
        item.category,
        item.subCategory,
    ].join("|");
}

function mergePayloads(left: PendingBillsPayload, right: PendingBillsPayload): PendingBillsPayload {
    const tombstones = new Map<string, string>();
    for (const stone of [...left.tombstones, ...right.tombstones]) {
        const old = tombstones.get(stone.id);
        if (!old || timeOf(stone.deletedAt) > timeOf(old)) {
            tombstones.set(stone.id, stone.deletedAt);
        }
    }

    const items = new Map<string, PendingBillItem>();
    const allItems = [...left.items, ...right.items];
    for (const item of allItems) {
        const deletedAt = tombstones.get(item.id);
        if (deletedAt && timeOf(item.updatedAt) <= timeOf(deletedAt)) {
            continue;
        }
        const old = items.get(item.id);
        if (!old || timeOf(item.updatedAt) >= timeOf(old.updatedAt)) {
            items.set(item.id, item);
        }
    }

    const byFingerprint = new Map<string, PendingBillItem>();
    for (const item of items.values()) {
        const key = fingerprint(item);
        const old = byFingerprint.get(key);
        if (!old || timeOf(item.updatedAt) >= timeOf(old.updatedAt)) {
            byFingerprint.set(key, item);
        }
    }
    const mergedItems = Array.from(byFingerprint.values()).sort(
        (a, b) => timeOf(b.date) - timeOf(a.date)
    );
    const recentStones = Array.from(tombstones.entries())
        .map(([id, deletedAt]) => ({ id, deletedAt }))
        .filter((stone) => Date.now() - timeOf(stone.deletedAt) <= TOMBSTONE_KEEP_MS);
    return { version: 1, items: mergedItems, tombstones: recentStones };
}

function readPendingFile(file: string, strict = false): PendingBillsPayload {
    try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        const tombstones = normalizeTombstones(raw && raw.tombstones);
        const deleted = new Map(tombstones.map((stone) => [stone.id, stone.deletedAt]));
        const items: PendingBillItem[] = [];
        if (Array.isArray(raw && raw.items)) {
            for (const item of raw.items) {
                const normalized = normalizeItem(item, "pending");
                if (!normalized) {
                    continue;
                }
                const deletedAt = deleted.get(normalized.id);
                if (deletedAt && timeOf(normalized.updatedAt) <= timeOf(deletedAt)) {
                    continue;
                }
                items.push(normalized);
            }
        }
        return { version: 1, items, tombstones };
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (strict && code !== "ENOENT") {
            throw new Error("待确认同步文件解析失败，已停止写入：" + file);
        }
        return { version: 1, items: [], tombstones: [] };
    }
}

function toPendingFileItem(item: PendingBillItem): PendingBillItem {
    return {
        id: item.id,
        date: item.date,
        amount: item.amount,
        typeRaw: item.typeRaw,
        category: item.category,
        subCategory: item.subCategory,
        remark: item.remark,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
    };
}

function writePendingFile(file: string, payload: PendingBillsPayload) {
    const temp = `${file}.part`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const data = {
        version: 1,
        items: payload.items.map(toPendingFileItem),
        tombstones: normalizeTombstones(payload.tombstones),
    };
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(temp, file);
}

function readSceneFile(file: string, strict = false): SceneFileData {
    try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        const processed: SceneProcessedMark[] = [];
        const cutoff = Date.now() - TOMBSTONE_KEEP_MS;
        if (raw && Array.isArray(raw.processed)) {
            for (const item of raw.processed) {
                if (item && item.id) {
                    const processedAt = String(item.processedAt || new Date().toISOString());
                    if (timeOf(processedAt) >= cutoff) {
                        processed.push({ id: String(item.id), processedAt });
                    }
                }
            }
        }
        return {
            version: Number(raw && raw.version) || 1,
            records: raw && Array.isArray(raw.records) ? raw.records : [],
            tombstones: normalizeTombstones(raw && raw.tombstones),
            processed,
        };
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (strict && code !== "ENOENT") {
            throw new Error("场景同步文件解析失败，已停止写入：" + file);
        }
        return { version: 1, records: [], tombstones: [], processed: [] };
    }
}

function writeSceneFile(file: string, data: SceneFileData) {
    const temp = `${file}.part`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // v1.8 云端 records[] 只保留未处理记录；旧格式带 processedAt 的
    // 记录在下次写入时迁移为 processed[] 标记。
    const records: any[] = [];
    const processed = new Map<string, SceneProcessedMark>();
    for (const mark of data.processed || []) {
        if (mark && mark.id) {
            const current = processed.get(mark.id);
            if (!current || timeOf(mark.processedAt) >= timeOf(current.processedAt)) {
                processed.set(mark.id, mark);
            }
        }
    }
    for (const record of data.records) {
        if (!record || !record.id) {
            records.push(record);
            continue;
        }
        const id = String(record.id);
        // 旧格式 record.processedAt 迁移为标记；已有 processed 标记的
        // 记录也不再写回 records[]。两者同时存在时保留较新的时间。
        if (record.processedAt) {
            const processedAt = String(record.processedAt);
            const current = processed.get(id);
            if (!current || timeOf(processedAt) > timeOf(current.processedAt)) {
                processed.set(id, { id, processedAt });
            }
            continue;
        }
        if (processed.has(id)) {
            continue;
        }
        records.push(record);
    }
    const payload = {
        version: data.version || 1,
        records,
        tombstones: normalizeTombstones(data.tombstones),
        processed: Array.from(processed.values())
            .filter((mark) => timeOf(mark.processedAt) >= Date.now() - TOMBSTONE_KEEP_MS)
            .sort((a, b) => timeOf(b.processedAt) - timeOf(a.processedAt)),
    };
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(temp, file);
}

function sceneSyncTime(record: any): number {
    return timeOf(
        String(
            (record && (record.updatedAt || record.processedAt || record.createdAt)) ||
            new Date().toISOString()
        )
    );
}

function sceneItems(data: SceneFileData): PendingBillItem[] {
    const tombstones = new Map(data.tombstones.map((stone) => [stone.id, stone.deletedAt]));
    const processed = new Set((data.processed || []).map((mark) => mark.id));
    const items: PendingBillItem[] = [];
    for (const record of data.records) {
        if (!record || !record.id) {
            continue;
        }
        const recordId = String(record.id);
        const deletedAt = tombstones.get(recordId);
        if (deletedAt && sceneSyncTime(record) <= timeOf(deletedAt)) {
            continue;
        }
        // v1.8 云端只保留未处理记录；processed[] 是已处理标记。
        // 兼容旧文件里仍带 processedAt 的历史记录。
        if (processed.has(recordId) || record.processedAt) {
            continue;
        }
        const bills = Array.isArray(record.bills) ? record.bills : [];
        for (const bill of bills) {
            const normalized = normalizeItem(bill, "scene");
            if (normalized) {
                normalized.sceneRecordId = recordId;
                items.push(normalized);
            }
        }
    }
    return items;
}

async function combinedItems(): Promise<PendingBillItem[]> {
    const pending = readPendingFile(findPendingFile()).items;
    const scene = sceneItems(readSceneFile(findSceneFile()));
    const byId = new Map<string, PendingBillItem>();
    for (const item of [...pending, ...scene]) {
        const old = byId.get(item.id);
        if (!old || timeOf(item.updatedAt) >= timeOf(old.updatedAt)) {
            byId.set(item.id, item);
        }
    }
    const byFingerprint = new Map<string, PendingBillItem>();
    for (const item of byId.values()) {
        const key = fingerprint(item);
        const old = byFingerprint.get(key);
        if (!old || timeOf(item.updatedAt) >= timeOf(old.updatedAt)) {
            byFingerprint.set(key, item);
        }
    }
    const items = Array.from(byFingerprint.values()).sort((a, b) => timeOf(b.date) - timeOf(a.date));
    for (const item of items) {
        try {
            const duplicateId = await findDuplicateRecordForPending(item);
            if (duplicateId != null) {
                item.duplicateRecordId = duplicateId;
            }
        } catch (error) {
            // 数据库尚未就绪时不影响待确认列表本身
        }
    }
    return items;
}

function broadcastPending() {
    if (broadcastTimer) {
        clearTimeout(broadcastTimer);
    }
    broadcastTimer = setTimeout(async () => {
        broadcastTimer = null;
        const items = await combinedItems();
        const file = findPendingFile();
        const sceneFile = findSceneFile();
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send(IpcType.PENDING_BILLS_EVENT, { file, sceneFile, items });
            }
        }
    }, 250);
}

function startWatchers() {
    const dirs = uniqueDirs();
    const signature = dirs.join("\n");
    if (signature === watchedSignature && watchers.length > 0) {
        return;
    }
    watchedSignature = signature;
    for (const watcher of watchers) {
        try {
            watcher.close();
        } catch (error) {
            continue;
        }
    }
    watchers = [];
    for (const dir of dirs) {
        try {
            const watcher = fs.watch(dir, (event, filename) => {
                const name = filename ? String(filename) : "";
                if (!name || name === PENDING_FILE || name === SCENE_FILE) {
                    broadcastPending();
                }
                if (!name || name === "record-merchant-categories.json" ||
                    name === "record-scene-profiles.json" ||
                    name === "record-scene-profile-samples.json") {
                    syncMobileAuxFiles();
                }
            });
            watchers.push(watcher);
        } catch (error) {
            logError("watch pending bills failed:" + error);
        }
    }
}

export function refreshPendingBills() {
    startWatchers();
    broadcastPending();
}

async function getPending() {
    return {
        file: findPendingFile(),
        sceneFile: findSceneFile(),
        version: 1,
        items: await combinedItems(),
    };
}

function applySceneUpdates(incoming: PendingBillItem[]): boolean {
    if (incoming.length === 0) {
        return false;
    }
    const file = findSceneFile();
    const data = readSceneFile(file, true);
    const now = new Date().toISOString();
    const processed = new Set((data.processed || []).map((mark) => mark.id));
    const tombstones = new Map(data.tombstones.map((stone) => [stone.id, stone.deletedAt]));
    let changed = false;
    for (const item of incoming) {
        if (!item.sceneRecordId) {
            continue;
        }
        const record = data.records.find((entry) => entry && String(entry.id) === item.sceneRecordId);
        const deletedAt = record ? tombstones.get(String(record.id)) : undefined;
        if (
            !record ||
            record.processedAt ||
            processed.has(String(record.id)) ||
            (deletedAt && sceneSyncTime(record) <= timeOf(deletedAt)) ||
            !Array.isArray(record.bills)
        ) {
            continue;
        }
        const index = record.bills.findIndex((bill: any) => bill && String(bill.id) === item.id);
        if (index < 0) {
            continue;
        }
        const oldBill = record.bills[index];
        const oldUpdatedAt = timeOf(String(oldBill.updatedAt || oldBill.createdAt || ""));
        if (oldUpdatedAt > timeOf(item.updatedAt)) {
            continue;
        }
        const same =
            String(oldBill.date || "") === item.date &&
            Number(oldBill.amount || 0) === item.amount &&
            (oldBill.typeRaw === "income" || oldBill.typeRaw === "收入" ? "income" : "expense") === item.typeRaw &&
            String(oldBill.category || "") === item.category &&
            String(oldBill.subCategory || "") === item.subCategory &&
            String(oldBill.remark || "") === item.remark;
        if (same) {
            continue;
        }
        record.bills[index] = {
            ...oldBill,
            date: item.date,
            amount: item.amount,
            typeRaw: item.typeRaw,
            category: item.category,
            subCategory: item.subCategory,
            remark: item.remark,
            updatedAt: item.updatedAt || now,
        };
        record.updatedAt = now;
        changed = true;
    }
    if (changed) {
        writeSceneFile(file, data);
    }
    return changed;
}

async function savePending(input: any) {
    const pendingFile = findPendingFile();
    const current = readPendingFile(pendingFile);
    const incoming = normalizePayload(input);
    const pendingItems = incoming.items.filter((item) => item.source !== "scene");
    const merged = mergePayloads(current, { version: 1, items: pendingItems, tombstones: [] });
    const before = JSON.stringify(current.items.map(toPendingFileItem));
    const after = JSON.stringify(merged.items.map(toPendingFileItem));
    if (before !== after || (pendingItems.length > 0 && !fs.existsSync(pendingFile))) {
        // 写回前严格解析一次，文件损坏时停止写入而不是用空数据覆盖。
        const verified = readPendingFile(pendingFile, true);
        writePendingFile(pendingFile, mergePayloads(verified, { version: 1, items: pendingItems, tombstones: [] }));
    }
    applySceneUpdates(incoming.items.filter((item) => item.source === "scene"));
    broadcastPending();
    return {
        file: pendingFile,
        sceneFile: findSceneFile(),
        version: 1,
        items: await combinedItems(),
    };
}

function removeSceneBill(id: string): boolean {
    const file = findSceneFile();
    const data = readSceneFile(file, true);
    const now = new Date().toISOString();
    const tombstones = new Map(data.tombstones.map((stone) => [stone.id, stone.deletedAt]));
    for (let recordIndex = 0; recordIndex < data.records.length; recordIndex++) {
        const record = data.records[recordIndex];
        if (!record || !Array.isArray(record.bills)) {
            continue;
        }
        const deletedAt = tombstones.get(String(record.id));
        if (deletedAt && sceneSyncTime(record) <= timeOf(deletedAt)) {
            continue;
        }
        const index = record.bills.findIndex((bill: any) => bill && String(bill.id) === id);
        if (index < 0) {
            continue;
        }
        record.bills = record.bills.filter((bill: any) => bill && String(bill.id) !== id);
        record.updatedAt = now;
        if (record.bills.length === 0) {
            // v1.8：已处理记录不再写入云端 records，只同步 processed 标记。
            const recordId = String(record.id);
            data.records.splice(recordIndex, 1);
            data.processed = (data.processed || []).filter((mark) => mark.id !== recordId);
            data.processed.push({ id: recordId, processedAt: now });
        }
        writeSceneFile(file, data);
        return true;
    }
    return false;
}

async function deletePending(id: string) {
    const pendingFile = findPendingFile();
    const payload = readPendingFile(pendingFile);
    const item = payload.items.find((entry) => entry.id === id);
    if (item) {
        // 写回前严格解析，避免文件损坏时用空数据覆盖。
        const latest = readPendingFile(pendingFile, true);
        const now = new Date().toISOString();
        latest.items = latest.items.filter((entry) => entry.id !== id);
        latest.tombstones.push({ id, deletedAt: now });
        const merged = mergePayloads(latest, latest);
        writePendingFile(pendingFile, merged);
    } else if (removeSceneBill(id)) {
        // scene bill 删除没有 bill-level tombstone；直接从记录里移除，
        // 记录本身保留，最后一条移除后移出 records 并写 processed[] 标记。
    }
    broadcastPending();
    return {
        file: pendingFile,
        sceneFile: findSceneFile(),
        version: 1,
        items: await combinedItems(),
    };
}

function buildCreatedRecord(id: number, item: PendingBillItem) {
    return {
        id,
        date: new Date(item.date),
        amount: item.amount,
        type: item.typeRaw === "income" ? "收入" : "支出",
        category: item.category,
        subCategory: item.subCategory,
        remark: item.remark,
        isDeleted: false,
        syncId: 0,
        countInBudget: 1,
    };
}

async function confirmPending(id: string) {
    const pendingFile = findPendingFile();
    const pendingPayload = readPendingFile(pendingFile);
    const pendingTombstones = new Map(pendingPayload.tombstones.map((stone) => [stone.id, stone.deletedAt]));
    let item = pendingPayload.items.find((entry) => entry.id === id);
    let sceneRecordId = "";
    let sceneItem: PendingBillItem | undefined;
    if (item) {
        const deletedAt = pendingTombstones.get(item.id);
        if (deletedAt && timeOf(item.updatedAt) <= timeOf(deletedAt)) {
            item = undefined;
        }
    }
    if (!item) {
        const sceneData = readSceneFile(findSceneFile(), true);
        const processed = new Set((sceneData.processed || []).map((mark) => mark.id));
        const sceneTombstones = new Map(sceneData.tombstones.map((stone) => [stone.id, stone.deletedAt]));
        for (const record of sceneData.records) {
            const deletedAt = record ? sceneTombstones.get(String(record.id)) : undefined;
            if (
                !record ||
                record.processedAt ||
                processed.has(String(record.id)) ||
                (deletedAt && sceneSyncTime(record) <= timeOf(deletedAt)) ||
                !Array.isArray(record.bills)
            ) {
                continue;
            }
            const bill = record.bills.find((entry: any) => entry && String(entry.id) === id);
            if (bill) {
                const normalized = normalizeItem(bill, "scene");
                if (normalized) {
                    normalized.sceneRecordId = String(record.id);
                    sceneItem = normalized;
                    sceneRecordId = String(record.id);
                }
                break;
            }
        }
        item = sceneItem;
    }
    if (!item) {
        return {
            file: pendingFile,
            sceneFile: findSceneFile(),
            version: 1,
            items: await combinedItems(),
        };
    }
    if (!sceneRecordId) {
        // 创建正式账单前确认 pending 文件仍可解析，避免写正式账单后才发现无法移除同步项。
        readPendingFile(pendingFile, true);
    }
    const recordId = await createRecord({
        id: 0,
        date: new Date(item.date),
        amount: item.amount,
        type: item.typeRaw === "income" ? "收入" : "支出",
        category: item.category,
        subCategory: item.subCategory,
        remark: item.remark,
        isDeleted: false,
        syncId: 0,
        countInBudget: 1,
    });
    const createdRecord = buildCreatedRecord(recordId, item);
    if (sceneRecordId) {
        removeSceneBill(id);
    } else {
        // createRecord 是异步的，期间移动端可能改写同步文件；
        // 这里重新读取，避免用确认前快照覆盖新写入的待确认项。
        const latest = readPendingFile(pendingFile, true);
        const now = new Date().toISOString();
        latest.items = latest.items.filter((entry) => entry.id !== id);
        latest.tombstones.push({ id, deletedAt: now });
        const merged = mergePayloads(latest, latest);
        writePendingFile(pendingFile, merged);
    }
    broadcastPending();
    return {
        file: pendingFile,
        sceneFile: findSceneFile(),
        version: 1,
        items: await combinedItems(),
        record: createdRecord,
    };
}

export function pendingBillsListeners() {
    if (listenersRegistered) {
        return;
    }
    listenersRegistered = true;
    ipcMain.handle(IpcType.PENDING_BILLS_GET, async () => {
        try {
            return { ok: true, data: await getPending() };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    ipcMain.handle(IpcType.PENDING_BILLS_SAVE, async (event, payload) => {
        try {
            return { ok: true, data: await savePending(payload) };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    ipcMain.handle(IpcType.PENDING_BILLS_DELETE, async (event, id) => {
        try {
            return { ok: true, data: await deletePending(String(id || "")) };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    ipcMain.handle(IpcType.PENDING_BILLS_CONFIRM, async (event, id) => {
        try {
            return { ok: true, data: await confirmPending(String(id || "")) };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    startWatchers();
    syncMobileAuxFiles();
    onCloudSyncCompleted(() => {
        refreshPendingBills();
        syncMobileAuxFiles();
    });
}
