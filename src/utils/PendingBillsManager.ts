import { IpcType } from "@/models/IpcResponse";
import { PendingBillItem, PendingBillTombstone } from "@/models/PendingBill";
import { Record } from "@/models/Record";

export interface PendingBillsResult {
    file: string;
    version: number;
    items: PendingBillItem[];
    record?: Record;
}

interface PendingResponse {
    ok: boolean;
    data?: PendingBillsResult;
    error?: string;
}

async function invoke(channel: string, ...args: any[]): Promise<PendingBillsResult> {
    const response = await window.electron.ipcRenderer.invoke(channel, ...args) as PendingResponse;
    if (!response || response.ok !== true || !response.data) {
        throw new Error((response && response.error) || "待确认账单操作失败");
    }
    return response.data;
}

export function fetchPendingBills() {
    return invoke(IpcType.PENDING_BILLS_GET);
}

export function savePendingBills(items: PendingBillItem[], tombstones: PendingBillTombstone[] = []) {
    // 避免把 Vue reactive proxy 直接传给 IPC，structured clone 无法克隆代理对象
    const payload = JSON.parse(JSON.stringify({ version: 1, items, tombstones }));
    return invoke(IpcType.PENDING_BILLS_SAVE, payload);
}

export function deletePendingBill(id: string) {
    return invoke(IpcType.PENDING_BILLS_DELETE, id);
}

export function confirmPendingBill(id: string) {
    return invoke(IpcType.PENDING_BILLS_CONFIRM, id);
}
