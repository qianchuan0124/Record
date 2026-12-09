import { mergeCloudV2Versions, v2DeviceKey } from "@/utils/CloudVersionMerge";

function version(kind: "cloud" | "v2", id: string, created = 1000, label = "Mac", deviceKey = "tag-a") {
    return {
        key: `${kind}:${id}`,
        kind,
        created_ts: created,
        device_label: label,
        deviceKey,
        snapshot: id,
        isMine: false,
        record_count: 1,
        size: 1,
        downloaded: true,
        is_latest: false,
        created_at: "",
        v2Snapshot: undefined,
        has_conflicts: undefined,
        conflict_count: undefined,
    };
}

describe("cloud and v2 version pairing", () => {
    it("uses device_tag for v2 device keys", () => {
        expect(v2DeviceKey({ device_tag: "7cc5" })).toBe("7cc5");
        expect(v2DeviceKey({ device_tag: null })).toBe("");
        expect(v2DeviceKey({})).toBe("");
    });

    it("attaches a unique v2 snapshot to the matching cloud snapshot", () => {
        const cloud = version("cloud", "record_20260101_120000_ab12_manual.db", 1000);
        const v2 = version("v2", "record-backup-20260101-120000-device.json", 1001);
        const merged = mergeCloudV2Versions([cloud], [v2]);
        expect(merged).toHaveLength(1);
        expect(merged[0].v2Snapshot).toBe(v2.snapshot);
    });

    it("collapses v2 state and backup within five seconds when there is no cloud snapshot", () => {
        const state = version("v2", ".record-state-device.json", 1001);
        const backup = version("v2", "record-backup-20260101-120000-device.json", 1005);
        const merged = mergeCloudV2Versions([], [state, backup]);
        expect(merged).toHaveLength(1);
        expect(merged[0].snapshot).toBe(backup.snapshot);

        const farState = version("v2", ".record-state-other.json", 1001);
        const farBackup = version("v2", "record-backup-20260101-120000-other.json", 1007);
        expect(mergeCloudV2Versions([], [farState, farBackup])).toHaveLength(2);
    });

    it("does not pair two different devices that share the same label", () => {
        const cloud = version("cloud", "record_20260101_120000_ab12_manual.db", 1000, "Mac", "tag-a");
        const v2 = version("v2", "record-backup-20260101-120000-device-b.json", 1001, "Mac", "tag-b");
        const merged = mergeCloudV2Versions([cloud], [v2]);
        expect(merged).toHaveLength(2);
        expect(merged[0].v2Snapshot).toBeUndefined();
    });

    it("prefers the v2 backup when state and backup share the same timestamp", () => {
        const cloud = version("cloud", "record_20260101_120000_ab12_manual.db", 1000);
        const state = version("v2", ".record-state-device.json", 1001);
        const backup = version("v2", "record-backup-20260101-120000-device.json", 1001);
        const merged = mergeCloudV2Versions([cloud], [state, backup]);
        expect(merged).toHaveLength(1);
        expect(merged[0].v2Snapshot).toBe(backup.snapshot);
    });

    it("reuses a v2 candidate for only one cloud row", () => {
        const first = version("cloud", "record_20260101_120000_ab12_manual.db", 1000);
        const second = version("cloud", "record_20260101_120000_ab12_manual_2.db", 1000);
        const v2 = version("v2", "record-backup-20260101-120000-device.json", 1001);
        const merged = mergeCloudV2Versions([first, second], [v2]);
        expect(merged).toHaveLength(2);
        expect(merged[0].v2Snapshot).toBe(v2.snapshot);
        expect(merged[1].v2Snapshot).toBeUndefined();
    });

    it("does not pair legacy snapshots when both sides lack a device key", () => {
        const cloud = { ...version("cloud", "record_20260101_120000_ab12_manual.db", 1000), deviceKey: undefined as unknown as string };
        const v2 = { ...version("v2", "record-backup-20260101-120000-device.json", 1001), deviceKey: undefined as unknown as string };
        expect(mergeCloudV2Versions([cloud], [v2])).toHaveLength(2);
    });

    it("does not fall back to device labels when only one side has a device key", () => {
        const cloud = version("cloud", "record_20260101_120000_ab12_manual.db", 1000, "Mac", "tag-a");
        const v2 = { ...version("v2", "record-backup-20260101-120000-device.json", 1001), deviceKey: undefined as unknown as string };
        const merged = mergeCloudV2Versions([cloud], [v2]);
        expect(merged).toHaveLength(2);
        expect(merged[0].v2Snapshot).toBeUndefined();
    });

    it("does not guess when multiple v2 snapshots match the same label and time", () => {
        const cloud = version("cloud", "record_20260101_120000_ab12_manual.db", 1000);
        const first = version("v2", "record-backup-20260101-120000-device-a.json", 1001);
        const second = version("v2", "record-backup-20260101-120000-device-b.json", 1002);
        const merged = mergeCloudV2Versions([cloud], [first, second]);
        expect(merged).toHaveLength(3);
        expect(merged[0].v2Snapshot).toBeUndefined();
        expect(merged.slice(1).map((item) => item.snapshot)).toEqual([first.snapshot, second.snapshot]);
    });

    it("keeps unrelated cloud and v2 rows separate", () => {
        const cloud = version("cloud", "record_20260101_120000_ab12_manual.db", 1000, "Mac-A", "tag-a");
        const v2 = version("v2", "record-backup-20260101-130000-device.json", 5000, "Mac-B", "tag-b");
        expect(mergeCloudV2Versions([cloud], [v2])).toHaveLength(2);
    });
});
