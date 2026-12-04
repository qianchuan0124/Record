import fs from "fs";
import path from "path";
import os from "os";
import { cloudSyncFolder, cloudSyncRoot } from "./CloudSync";
import { userDataPath } from "@/db/Database";

const MERCHANT_FILE = "record-merchant-categories.json";
const SCENE_PROFILE_FILE = "record-scene-profiles.json";
const SCENE_SAMPLE_FILE = "record-scene-profile-samples.json";
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

interface AuxResult {
    merchantRules: number;
    sceneProfiles: number;
    sceneSamples: number;
}

function timeOf(value: any): number {
    const time = Date.parse(String(value || ""));
    return isNaN(time) ? 0 : time;
}

function dirs(): string[] {
    const home = os.homedir();
    const folder = cloudSyncFolder(false);
    const root = cloudSyncRoot();
    const values = [
        folder,
        root,
        folder ? path.dirname(folder) : "",
        path.join(home, "Desktop"),
        path.join(home, "Desktop", "记账清单"),
        path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "记账清单"),
    ];
    const result: string[] = [];
    for (const value of values) {
        if (!value) {
            continue;
        }
        try {
            if (fs.statSync(value).isDirectory() && result.indexOf(path.resolve(value)) < 0) {
                result.push(path.resolve(value));
            }
        } catch (error) {
            continue;
        }
    }
    return result;
}

function findFile(name: string): string {
    let newest = "";
    let newestTime = 0;
    for (const dir of dirs()) {
        const file = path.join(dir, name);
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
    return newest;
}

function readJson(file: string): any {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        return null;
    }
}

function writeMirror(name: string, value: any) {
    const file = path.join(userDataPath, name);
    const temp = `${file}.part`;
    try {
        fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
        fs.renameSync(temp, file);
    } catch (error) {
        // storage mirror is best-effort; never touch the mobile source file
    }
}

function mergeMerchantRules(remote: any): number {
    const rules = Array.isArray(remote && remote.rules) ? remote.rules : [];
    if (rules.length === 0) {
        return 0;
    }
    const localFile = path.join(userDataPath, "merchant-categories.json");
    const local = readJson(localFile);
    const map = new Map<string, any>();
    for (const item of (local && Array.isArray(local.rules) ? local.rules : [])) {
        if (item && item.merchantKey) {
            map.set(String(item.merchantKey), item);
        }
    }
    for (const item of rules) {
        if (!item || !item.merchantKey) {
            continue;
        }
        const key = String(item.merchantKey);
        const old = map.get(key);
        if (!old || timeOf(item.updatedAt) > timeOf(old.updatedAt) ||
            (timeOf(item.updatedAt) === timeOf(old.updatedAt) && Number(item.hits || 0) > Number(old.hits || 0))) {
            map.set(key, item);
        }
    }
    writeMirror("merchant-categories.json", { version: 1, rules: Array.from(map.values()) });
    return map.size;
}

function mergeSceneProfiles(remote: any): number {
    const profiles = Array.isArray(remote && remote.profiles) ? remote.profiles : [];
    const tombstones = Array.isArray(remote && remote.tombstones) ? remote.tombstones : [];
    const localFile = path.join(userDataPath, "scene-profiles.json");
    const local = readJson(localFile);
    const map = new Map<string, any>();
    const stones = new Map<string, any>();
    for (const item of (local && Array.isArray(local.profiles) ? local.profiles : [])) {
        if (item && item.id) {
            map.set(String(item.id), item);
        }
    }
    for (const item of (local && Array.isArray(local.tombstones) ? local.tombstones : [])) {
        if (item && item.id) {
            stones.set(String(item.id), item);
        }
    }
    for (const item of tombstones) {
        if (item && item.id) {
            const id = String(item.id);
            const old = stones.get(id);
            if (!old || timeOf(item.deletedAt) > timeOf(old.deletedAt)) {
                stones.set(id, item);
            }
        }
    }
    for (const item of profiles) {
        if (!item || !item.id) {
            continue;
        }
        const id = String(item.id);
        const stone = stones.get(id);
        if (stone && timeOf(item.updatedAt) <= timeOf(stone.deletedAt)) {
            continue;
        }
        const old = map.get(id);
        if (!old || timeOf(item.updatedAt) > timeOf(old.updatedAt)) {
            map.set(id, item);
        }
    }
    const cutoff = Date.now() - KEEP_MS;
    const recentStones = Array.from(stones.values()).filter((item) => timeOf(item.deletedAt) >= cutoff);
    writeMirror("scene-profiles.json", {
        version: 1,
        profiles: Array.from(map.values()),
        tombstones: recentStones,
    });
    return map.size;
}

function mergeSceneSamples(remote: any): number {
    if (!remote || typeof remote !== "object" || Array.isArray(remote)) {
        return 0;
    }
    const localFile = path.join(userDataPath, "scene-profile-samples.json");
    const local = readJson(localFile);
    const map: { [key: string]: any } = local && typeof local === "object" ? { ...local } : {};
    for (const key of Object.keys(remote)) {
        const item = remote[key];
        if (!item || typeof item !== "object") {
            continue;
        }
        const old = map[key];
        if (!old || timeOf(item.updatedAt) > timeOf(old.updatedAt)) {
            map[key] = item;
        }
    }
    writeMirror("scene-profile-samples.json", map);
    return Object.keys(map).length;
}

/** 只同步存储到本机镜像；不渲染商户/场景策略业务 UI，也不回写移动端源文件。 */
export function syncMobileAuxFiles(): AuxResult {
    const merchant = findFile(MERCHANT_FILE);
    const profiles = findFile(SCENE_PROFILE_FILE);
    const samples = findFile(SCENE_SAMPLE_FILE);
    const merchantData = merchant ? readJson(merchant) : null;
    const profileData = profiles ? readJson(profiles) : null;
    const sampleData = samples ? readJson(samples) : null;
    return {
        merchantRules: merchantData ? mergeMerchantRules(merchantData) : 0,
        sceneProfiles: profileData ? mergeSceneProfiles(profileData) : 0,
        sceneSamples: sampleData ? mergeSceneSamples(sampleData) : 0,
    };
}
