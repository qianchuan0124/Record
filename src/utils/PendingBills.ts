import fs from "fs";
import path from "path";
import os from "os";
import { BrowserWindow, ipcMain } from "electron";
import { IpcType } from "@/models/IpcResponse";
import { createRecord } from "@/db/Database";
import { cloudSyncFolder, cloudSyncRoot, onCloudSyncCompleted } from "./CloudSync";
import { logError } from "./Log";

import { PendingBillItem, PendingBillTombstone, PendingBillsPayload } from "@/models/PendingBill";

const PENDING_FILE = "record-pending-bills.json";
const TOMBSTONE_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
let watchers: fs.FSWatcher[] = [];
let broadcastTimer: NodeJS.Timeout | null = null;
let listenersRegistered = false;
let watchedSignature = "";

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
        if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
            dirs.add(path.resolve(dir));
        }
    }
    return Array.from(dirs);
}

function findPendingFile(): string {
    let newest = "";
    let newestTime = 0;
    for (const dir of uniqueDirs()) {
        const file = path.join(dir, PENDING_FILE);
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
    return path.join(root, PENDING_FILE);
}

function timeOf(value: string): number {
    const timestamp = Date.parse(value);
    return isNaN(timestamp) ? 0 : timestamp;
}

function normalizeItem(raw: any): PendingBillItem | null {
    if (!raw || !raw.id) {
        return null;
    }
    const typeRaw = raw.typeRaw === "income" ? "income" : "expense";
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
    };
}

function normalizePayload(raw: any): PendingBillsPayload {
    const items: PendingBillItem[] = [];
    const tombstones: PendingBillTombstone[] = [];
    if (raw && Array.isArray(raw.items)) {
        for (const item of raw.items) {
            const normalized = normalizeItem(item);
            if (normalized) {
                items.push(normalized);
            }
        }
    }
    if (raw && Array.isArray(raw.tombstones)) {
        for (const item of raw.tombstones) {
            if (item && item.id) {
                const deletedAt = String(item.deletedAt || new Date().toISOString());
                if (Date.now() - timeOf(deletedAt) <= TOMBSTONE_KEEP_MS) {
                    tombstones.push({ id: String(item.id), deletedAt });
                }
            }
        }
    }
    return { version: 1, items, tombstones };
}

function fingerprint(item: PendingBillItem): string {
    return [
        item.date.slice(0, 16),
        Math.round(item.amount * 100) / 100,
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

function readFile(file: string): PendingBillsPayload {
    try {
        return normalizePayload(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (error) {
        return { version: 1, items: [], tombstones: [] };
    }
}

function writeFile(file: string, payload: PendingBillsPayload) {
    const temp = `${file}.part`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(temp, file);
}

function broadcastPending() {
    if (broadcastTimer) {
        clearTimeout(broadcastTimer);
    }
    broadcastTimer = setTimeout(() => {
        broadcastTimer = null;
        const file = findPendingFile();
        const payload = readFile(file);
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send(IpcType.PENDING_BILLS_EVENT, { file, items: payload.items });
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
                if (!filename || String(filename) === PENDING_FILE) {
                    broadcastPending();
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

function getPending() {
    const file = findPendingFile();
    const payload = readFile(file);
    return { file, version: 1, items: payload.items };
}

function savePending(input: any) {
    const file = findPendingFile();
    const current = readFile(file);
    const incoming = normalizePayload(input);
    const merged = mergePayloads(current, incoming);
    writeFile(file, merged);
    broadcastPending();
    return { file, version: 1, items: merged.items };
}

function deletePending(id: string) {
    const file = findPendingFile();
    const payload = readFile(file);
    const item = payload.items.find((entry) => entry.id === id);
    if (!item) {
        return { file, version: 1, items: payload.items };
    }
    const now = new Date().toISOString();
    payload.items = payload.items.filter((entry) => entry.id !== id);
    payload.tombstones.push({ id, deletedAt: now });
    const merged = mergePayloads(payload, payload);
    writeFile(file, merged);
    broadcastPending();
    return { file, version: 1, items: merged.items };
}

async function confirmPending(id: string) {
    const file = findPendingFile();
    const payload = readFile(file);
    const item = payload.items.find((entry) => entry.id === id);
    if (!item) {
        return { file, version: 1, items: payload.items };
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
    const createdRecord = {
        id: recordId,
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
    const now = new Date().toISOString();
    payload.items = payload.items.filter((entry) => entry.id !== id);
    payload.tombstones.push({ id, deletedAt: now });
    const merged = mergePayloads(payload, payload);
    writeFile(file, merged);
    broadcastPending();
    return { file, version: 1, items: merged.items, record: createdRecord };
}

export function pendingBillsListeners() {
    if (listenersRegistered) {
        return;
    }
    listenersRegistered = true;
    ipcMain.handle(IpcType.PENDING_BILLS_GET, async () => {
        try {
            return { ok: true, data: getPending() };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    ipcMain.handle(IpcType.PENDING_BILLS_SAVE, async (event, payload) => {
        try {
            return { ok: true, data: savePending(payload) };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    ipcMain.handle(IpcType.PENDING_BILLS_DELETE, async (event, id) => {
        try {
            return { ok: true, data: deletePending(String(id || "")) };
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
    onCloudSyncCompleted(refreshPendingBills);
}
