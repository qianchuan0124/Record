<template>
  <el-dialog
    v-model="visible"
    :title="L10n.sync_v2_prompt_title"
    width="520"
    align-center
    class="sync-v2-prompt">
    <div v-if="latest" class="sync-v2-source">
      <div class="source-title">{{ latest.device_label }}</div>
      <div class="source-meta">
        <span>{{ platformLabel(latest.platform) }}</span>
        <span>{{ latest.created_at }}</span>
        <span>{{ latest.record_count }} {{ L10n.record_count }}</span>
      </div>
    </div>
    <p class="sync-v2-message">{{ L10n.sync_v2_prompt_message }}</p>
    <template #footer>
      <div class="sync-v2-actions">
        <el-button @click="later">{{ L10n.sync_v2_later }}</el-button>
        <el-button class="prompt-overwrite" type="danger" plain :loading="overwriting" @click="overwrite">{{ L10n.sync_v2_overwrite }}</el-button>
        <el-button type="primary" :loading="merging" @click="merge">{{ L10n.sync_v2_merge }}</el-button>
      </div>
    </template>
  </el-dialog>

  <el-dialog
    v-model="conflictsVisible"
    :title="L10n.sync_v2_conflict_title"
    width="900"
    align-center
    class="sync-v2-conflicts"
    @opened="onConflictOpened">
    <div class="conflict-note">
      <div class="conflict-note-main">
        <span>{{ L10n.sync_v2_conflict_source }}</span>
        <strong>{{ report ? report.sourceDevice : L10n.sync_v2_unknown }}</strong>
        <span>·</span>
        <span>{{ L10n.sync_v2_conflict_note }}</span>
      </div>
      <div class="conflict-note-tip">{{ L10n.sync_v2_choose_tip }}</div>
    </div>
    <div class="conflict-tools">
      <span class="selected-progress">{{ L10n.sync_v2_pending_count }} {{ conflicts.length }} 处 · {{ L10n.sync_v2_selected }} {{ selectedCount }}</span>
      <span class="tool-spacer"></span>
      <el-button size="small" @click="setAll(false)">{{ L10n.sync_v2_all_local }}</el-button>
      <el-button size="small" @click="setAll(true)">{{ L10n.sync_v2_all_remote }}</el-button>
    </div>
    <div class="conflict-list">
      <section v-for="group in conflictGroups" :key="group.key" class="conflict-entity">
        <header class="entity-head">
          <el-tag size="small" effect="plain" class="entity-type">{{ entityLabel(group.entityType) }}</el-tag>
          <div class="entity-copy">
            <div class="entity-title-row">
              <span class="entity-title">{{ previewGroup(group).title }}</span>
              <el-tag v-if="willDelete(group)" type="danger" size="small" effect="plain">
                {{ L10n.delete }}
              </el-tag>
            </div>
            <div v-if="previewGroup(group).meta" class="entity-meta">{{ previewGroup(group).meta }}</div>
          </div>
          <span class="preview-tag">{{ L10n.sync_v2_preview }}</span>
          <span class="entity-count">{{ group.items.length }} {{ L10n.sync_v2_conflict_count }}</span>
        </header>

        <div v-for="item in group.items" :key="item.id" class="conflict-field">
          <div class="field-line">
            <span class="field-name">{{ fieldLabel(item.field) }}</span>
            <el-tag type="danger" size="small" effect="plain">{{ L10n.sync_v2_conflicting }}</el-tag>
            <span class="field-current">
              {{ L10n.sync_v2_selected }}：{{ choices[item.id] ? L10n.sync_v2_remote : L10n.sync_v2_local }}
            </span>
          </div>
          <div class="compare-grid">
            <button
              type="button"
              :class="['source-card', 'local', { selected: !choices[item.id] }]"
              @click="setChoice(item.id, false)">
              <span class="source-card-head">
                <span class="source-dot"></span>
                <span>{{ L10n.sync_v2_local }} · {{ platformLabel(item.localPlatform) }}</span>
                <span v-if="!choices[item.id]" class="selected-mark">✓</span>
              </span>
              <span class="source-card-value">{{ displayValue(item.field, item.local) }}</span>
            </button>
            <span class="vs-badge">VS</span>
            <button
              type="button"
              :class="['source-card', 'remote', { selected: choices[item.id] }]"
              @click="setChoice(item.id, true)">
              <span class="source-card-head">
                <span class="source-dot"></span>
                <span>{{ L10n.sync_v2_remote }} · {{ platformLabel(item.remotePlatform) }}</span>
                <span v-if="choices[item.id]" class="selected-mark">✓</span>
              </span>
              <span class="source-card-value">{{ displayValue(item.field, item.remote) }}</span>
            </button>
          </div>
        </div>
      </section>
    </div>
    <template #footer>
      <div class="conflict-footer">
        <span class="footer-tip">{{ L10n.sync_v2_apply_tip }}</span>
        <div class="footer-actions">
          <el-button @click="conflictsVisible = false">{{ L10n.cancel }}</el-button>
          <el-button type="primary" :loading="resolving" @click="applyConflicts">{{ L10n.sync_v2_apply }}</el-button>
        </div>
      </div>
    </template>
  </el-dialog>

  <el-dialog
    v-model="salaryReviewVisible"
    :title="L10n.sync_salary_duplicate_title"
    width="720px"
    align-center
    class="sync-salary-review"
    :close-on-click-modal="false">
    <div class="salary-review-copy">
      <p>{{ salaryReviewMessage }}</p>
      <div class="salary-review-toolbar">
        <span class="salary-review-count">
          {{ L10n.sync_v2_pending_count }} {{ salaryReview?.groups.length || 0 }} 组 · {{ salaryReview?.duplicateCount || 0 }} 条
        </span>
        <div class="salary-review-bulk">
          <el-button size="small" @click="setAllSalaryReviewActions('keep')">
            {{ L10n.sync_salary_keep_all }}
          </el-button>
          <el-button size="small" @click="setAllSalaryReviewActions('merge')">
            {{ L10n.sync_salary_merge_all }}
          </el-button>
        </div>
      </div>
      <div class="salary-review-legend">
        <span><strong>{{ L10n.sync_salary_keep }}</strong>{{ L10n.sync_salary_keep_desc }}</span>
        <span><strong>{{ L10n.sync_salary_merge }}</strong>{{ L10n.sync_salary_merge_desc }}</span>
      </div>
      <p class="salary-review-hint">{{ L10n.sync_salary_review_hint }}</p>
      <div class="salary-review-list">
        <div v-for="group in salaryReview?.groups || []" :key="group.key" class="salary-review-item">
          <span class="salary-review-entity">{{ entityLabel(group.entity) }}</span>
          <div class="salary-review-item-copy">
            <span class="salary-review-name">{{ group.title }}</span>
            <span class="salary-review-meta">{{ group.subtitle }} · {{ group.count }} 条</span>
          </div>
          <div class="salary-review-actions">
            <button
              v-for="action in salaryReviewActionsList"
              :key="action"
              type="button"
              :class="['salary-action', action, { selected: salaryReviewActions[group.key] === action }]"
              @click="setSalaryReviewAction(group, action)">
              {{ salaryActionLabel(action) }}
            </button>
          </div>
        </div>
      </div>
    </div>
    <template #footer>
      <div class="salary-review-footer">
        <span class="salary-review-footer-tip">{{ L10n.sync_salary_apply_tip }}</span>
        <div class="salary-review-footer-actions">
          <el-button @click="salaryReviewVisible = false">{{ L10n.cancel }}</el-button>
          <el-button type="primary" :loading="salaryResolving" @click="applySalaryReview">
            {{ L10n.sync_salary_apply }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import L10n from "@/configs/L10n.json";
import { IpcType } from "@/models/IpcResponse";
import { notifyCenter, NotifyType } from "@/utils/NotifyCenter";
import {
  fetchCloudSyncStatus,
  fetchSalaryReview,
  fetchV2Snapshots,
  mergeV2Snapshot,
  previewV2Snapshot,
  overwriteV2Snapshot,
  resolveSalaryReview,
  DuplicateAction,
  SalaryDuplicateGroup,
  SalaryDuplicateReview,
  SyncConflict,
  SyncMergeReport,
  V2SnapshotItem,
} from "./CloudSyncManager";

const visible = ref(false);
const conflictsVisible = ref(false);
const latest = ref<V2SnapshotItem | null>(null);
const queue = ref<V2SnapshotItem[]>([]);
const report = ref<SyncMergeReport | null>(null);
const conflicts = ref<SyncConflict[]>([]);
const choices = ref<{ [key: string]: boolean }>({});
const merging = ref(false);
const overwriting = ref(false);
const resolving = ref(false);
const salaryReviewVisible = ref(false);
const salaryReview = ref<SalaryDuplicateReview | null>(null);
const salaryReviewActions = ref<Record<string, DuplicateAction>>({});
const salaryReviewActionsList: DuplicateAction[] = ["keep", "merge"];
const salaryResolving = ref(false);
const salaryReviewMessage = computed(() =>
  L10n.sync_salary_duplicate_message.replace("%d", String(salaryReview.value?.groups.length || 0))
);
const salaryReviewIDsKey = "record.sync.salaryReviewIDs";
const promptBehindConflict = ref(false);
let promptCloseTimer: number | null = null;
let unsubscribeCloudSync: (() => void) | null = null;

watch(conflictsVisible, (open) => {
  document.body.classList.toggle("sync-v2-conflict-lock", open);
  if (!open && promptBehindConflict.value) {
    promptBehindConflict.value = false;
    visible.value = false;
  }
  if (!open && latest.value) {
    // 用户直接关闭冲突页（未点应用）时也要记住，否则自动同步会反复弹同一个快照。
    markDismissed(latest.value);
  }
  if (!open && promptCloseTimer) {
    window.clearTimeout(promptCloseTimer);
    promptCloseTimer = null;
  }
});

interface ConflictGroup {
  key: string;
  entityType: string;
  title: string;
  meta: string;
  items: SyncConflict[];
  localEntity?: any;
  remoteEntity?: any;
}

const conflictGroups = computed<ConflictGroup[]>(() => {
  const groups = new Map<string, ConflictGroup>();
  for (const item of conflicts.value) {
    const key = `${item.entityType}|${item.syncID}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        entityType: item.entityType,
        title: item.entityTitle || `${entityLabel(item.entityType)} · ${item.syncID}`,
        meta: item.entityMeta || "",
        items: [],
        localEntity: item.entityLocal,
        remoteEntity: item.entityRemote,
      };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return Array.from(groups.values());
});

const selectedCount = computed(() => conflicts.value.filter((item) => choices.value[item.id] === false || choices.value[item.id] === true).length);

let checking = false;
let timer: number | null = null;

function platformLabel(platform: string): string {
  if (platform === "ios") {
    return "iOS";
  }
  if (platform === "desktop") {
    return "Mac";
  }
  return platform || L10n.sync_v2_unknown;
}

function fieldLabel(field: string): string {
  const labels: { [key: string]: string } = {
    date: L10n.time,
    amount: L10n.amount,
    typeRaw: L10n.type,
    category: L10n.category,
    subCategory: L10n.sub_category,
    remark: L10n.remark,
    countInBudget: L10n.sync_v2_count_in_budget,
    deleted: L10n.delete,
    name: L10n.sync_v2_name,
    icon: L10n.sync_v2_icon,
    colorHex: L10n.sync_v2_color,
    order: L10n.sync_v2_order,
    parentName: L10n.sync_v2_parent,
    isArchived: L10n.sync_v2_archived,
    isSystem: L10n.sync_v2_system,
    bankName: L10n.sync_v2_bank,
    startDate: L10n.sync_v2_start_date,
    years: L10n.sync_v2_years,
    rate: L10n.sync_v2_rate,
    interest: L10n.sync_v2_interest,
    baseSalary: L10n.sync_v2_base_salary,
    overtimePay: L10n.sync_v2_overtime,
    oneTimeBonus: L10n.sync_v2_once_bonus,
    socialInsurance: L10n.sync_v2_insurance,
    tax: L10n.sync_v2_tax,
    taxRate: L10n.sync_v2_tax_rate,
    taxManual: L10n.sync_v2_tax_manual,
    bonus: L10n.sync_v2_bonus,
    cycleEnabled: L10n.sync_v2_cycle,
    startDay: L10n.sync_v2_start_day,
    endDay: L10n.sync_v2_end_day,
    incomeMode: L10n.sync_v2_income_mode,
    salaryTaxMonthMode: L10n.sync_v2_tax_month,
  };
  return labels[field] || field;
}

function display(value: string | number | boolean): string {
  if (typeof value === "boolean") {
    return value ? "是" : "否";
  }
  return String(value);
}

function entityLabel(entityType: string): string {
  const labels: { [key: string]: string } = {
    record: L10n.sync_v2_entity_record,
    category: L10n.sync_v2_entity_category,
    bank: L10n.sync_v2_entity_bank,
    deposit: L10n.sync_v2_entity_deposit,
    salary: L10n.sync_v2_entity_salary,
    bonus: L10n.sync_v2_entity_bonus,
    budget: L10n.sync_v2_entity_budget,
    setting: L10n.sync_v2_entity_setting,
  };
  return labels[entityType] || entityType;
}

function formatDate(value: string | number | boolean): string {
  const raw = String(value || "");
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10);
  }
  const time = typeof value === "number" ? value : Date.parse(raw);
  return time && !isNaN(time) ? new Date(time).toISOString().slice(0, 10) : raw;
}

function displayValue(field: string, value: string | number | boolean): string {
  if (value === "" || value === null || value === undefined) {
    return "（空）";
  }
  if (field === "date" || field === "startDate") {
    return formatDate(value);
  }
  if (field === "deleted") {
    return String(value);
  }
  if (field === "typeRaw") {
    return value === "income" ? "收入" : "支出";
  }
  if (field === "countInBudget" || field === "isArchived" || field === "isSystem" || field === "cycleEnabled" || field === "taxManual") {
    return value ? "是" : "否";
  }
  if (field === "incomeMode") {
    return value === "next" ? "下月" : "当前月";
  }
  if (field === "salaryTaxMonthMode") {
    return value === "previous" ? "上月" : "当月";
  }
  if (["amount", "interest", "baseSalary", "overtimePay", "oneTimeBonus", "socialInsurance", "tax", "bonus"].indexOf(field) >= 0) {
    return `¥${(Number(value) || 0).toFixed(2)}`;
  }
  if (field === "rate" || field === "taxRate") {
    return `${Number(value) || 0}%`;
  }
  if (field === "years") {
    return `${Number(value) || 0} 年`;
  }
  if (field === "colorHex" && /^#[0-9a-f]{6}$/i.test(String(value || ""))) {
    return `${value}`;
  }
  return display(value);
}

function willDelete(group: ConflictGroup): boolean {
  return group.items.some((item) => item.field === "deleted" && choices.value[item.id] === true);
}

function previewGroup(group: ConflictGroup): { title: string; meta: string } {
  const source = group.localEntity || group.remoteEntity;
  if (!source) {
    return { title: group.title, meta: group.meta };
  }
  const preview: any = { ...source };
  for (const item of group.items) {
    preview[item.field] = choices.value[item.id] ? item.remote : item.local;
  }
  const entityType = group.entityType;
  if (entityType === "record") {
    const type = preview.typeRaw === "income" ? "收入" : "支出";
    return {
      title: `账单 · ${formatDate(preview.date)} · ${type} ${formatMoney(preview.amount)}`,
      meta: [preview.category, preview.subCategory, preview.remark]
        .filter((part) => String(part || "").trim())
        .join(" / "),
    };
  }
  if (entityType === "category") {
    return { title: `分类 · ${preview.name || "未命名"}`, meta: preview.parentName ? `父分类 ${preview.parentName}` : "顶级分类" };
  }
  if (entityType === "bank") {
    return { title: `银行 · ${preview.name || "未命名"}`, meta: `颜色 ${preview.colorHex || "默认"} · 排序 ${Number(preview.order) || 0}` };
  }
  if (entityType === "budget") {
    return { title: `预算 · ${preview.name || "未命名"}`, meta: `金额 ${formatMoney(preview.amount)}` };
  }
  if (entityType === "salary") {
    const netPay = Number(preview.baseSalary) + Number(preview.overtimePay) + Number(preview.oneTimeBonus) - Number(preview.socialInsurance) - Number(preview.tax);
    return {
      title: `工资 · ${formatDate(preview.date)}`,
      meta: `基本工资 ${formatMoney(preview.baseSalary)} · 实发 ${formatMoney(netPay)} · 个税 ${formatMoney(preview.tax)}`,
    };
  }
  if (entityType === "bonus") {
    return { title: `年终奖 · ${formatDate(preview.date)}`, meta: `奖金 ${formatMoney(preview.bonus)} · 个税 ${formatMoney(preview.tax)}` };
  }
  if (entityType === "deposit") {
    return {
      title: `存款 · ${preview.bankName || "未命名银行"}`,
      meta: `${formatMoney(preview.amount)} · ${formatDate(preview.startDate)} · ${Number(preview.years) || 0} 年`,
    };
  }
  return { title: group.title, meta: group.meta };
}

function formatMoney(value: any): string {
  return `¥${(Number(value) || 0).toFixed(2)}`;
}

function dismissKey(snapshot: V2SnapshotItem): string {
  return `record.sync.v2.dismissed.${snapshot.snapshot}.${snapshot.created_ts}`;
}

function isDismissed(snapshot: V2SnapshotItem): boolean {
  try {
    return localStorage.getItem(dismissKey(snapshot)) === "1";
  } catch (error) {
    return false;
  }
}

function markDismissed(snapshot: V2SnapshotItem) {
  try {
    localStorage.setItem(dismissKey(snapshot), "1");
  } catch (error) {
    // ignore storage errors
  }
}

function processedKey(snapshot: V2SnapshotItem): string {
  return `${snapshot.snapshot}|${snapshot.created_ts}|${snapshot.size}`;
}

function readProcessed(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem("record.sync.v2.processed") || "[]");
    return Array.isArray(value) ? value.map(String) : [];
  } catch (error) {
    return [];
  }
}

function writeProcessed(values: string[]) {
  try {
    localStorage.setItem("record.sync.v2.processed", JSON.stringify(values.slice(-30)));
  } catch (error) {
    // ignore storage errors
  }
}

async function checkRemote(manual = false, targetSnapshot = "") {
  if (checking || visible.value || conflictsVisible.value || salaryReviewVisible.value) {
    return;
  }
  checking = true;
  try {
    const status = await fetchCloudSyncStatus();
    // 自动检测只在自动同步开启时运行；手动检查不受此限制。
    if (!status.autoSync && !manual) {
      visible.value = false;
      queue.value = [];
      return;
    }
    // 周期检查不预计算冲突；真正合并前 autoMergeLatest 会再做只读预览。
    const list = await fetchV2Snapshots(manual);
    const remote = list.filter((item) => !item.is_mine);
    if (remote.length === 0) {
      if (manual) {
        ElMessage.info(L10n.sync_v2_no_remote);
      } else {
        visible.value = false;
      }
      return;
    }
    if (targetSnapshot) {
      const target = remote.find((item) => item.snapshot === targetSnapshot);
      if (!target) {
        ElMessage.info(L10n.sync_v2_no_remote);
        return;
      }
      queue.value = [target];
      showNext();
      return;
    }
    const states = remote.filter((item) => item.snapshot.replace(/^\./, "").indexOf("record-state-") === 0);
    if (status.autoSync && !manual && states.length > 0) {
      await autoMergeLatest(states[0]);
      return;
    }
    queue.value = (states.length > 0 ? states : remote).filter((item) => !isDismissed(item));
    showNext();
  } catch (error) {
    // no sync folder or not configured
  } finally {
    checking = false;
  }
}

function showNext() {
  latest.value = null;
  visible.value = false;
  while (queue.value.length > 0) {
    const next = queue.value.shift();
    if (next && !isDismissed(next)) {
      latest.value = next;
      visible.value = true;
      return;
    }
  }
}

function later() {
  if (latest.value) {
    markDismissed(latest.value);
  }
  showNext();
}

function setChoice(id: string, value: string | number | boolean) {
  choices.value = { ...choices.value, [id]: value === true };
}

function setAll(value: boolean) {
  const next: { [key: string]: boolean } = {};
  for (const item of conflicts.value) {
    next[item.id] = value;
  }
  choices.value = next;
}

function schedulePromptClose() {
  if (promptCloseTimer) {
    window.clearTimeout(promptCloseTimer);
  }
  promptCloseTimer = window.setTimeout(() => {
    promptCloseTimer = null;
    if (promptBehindConflict.value) {
      promptBehindConflict.value = false;
      visible.value = false;
    }
  }, 320);
}

function showConflictReport(source: SyncMergeReport) {
  report.value = source;
  conflicts.value = source.conflicts;
  const next: { [key: string]: boolean } = {};
  for (const item of source.conflicts) {
    next[item.id] = false;
  }
  choices.value = next;
  conflictsVisible.value = true;
}

function onConflictOpened() {
  if (promptBehindConflict.value) {
    promptBehindConflict.value = false;
    visible.value = false;
  }
  if (promptCloseTimer) {
    window.clearTimeout(promptCloseTimer);
    promptCloseTimer = null;
  }
}

async function autoMergeLatest(candidate: V2SnapshotItem) {
  if (merging.value || isDismissed(candidate)) {
    return;
  }
  const key = processedKey(candidate);
  if (readProcessed().indexOf(key) >= 0) {
    return;
  }
  merging.value = true;
  choices.value = {};
  try {
    latest.value = candidate;
    // 冲突预览只读；确认前不写数据库，也不推进 Base。
    const preview = await previewV2Snapshot(candidate.snapshot);
    report.value = preview.report;
    if (preview.report.conflicts.length > 0) {
      showConflictReport(preview.report);
      return;
    }
    const result = await mergeV2Snapshot(candidate.snapshot);
    report.value = result.report;
    if (result.report.conflicts.length > 0) {
      showConflictReport(result.report);
      return;
    }
    const processed = readProcessed();
    processed.push(key);
    writeProcessed(processed);
    await showSalaryReview(result.salary_review);
    ElMessage.success(L10n.sync_v2_merge_done);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.sync_v2_failed);
  } finally {
    merging.value = false;
  }
}

async function merge() {
  if (!latest.value || merging.value) {
    return;
  }
  merging.value = true;
  choices.value = {};
  try {
    const preview = await previewV2Snapshot(latest.value.snapshot);
    report.value = preview.report;
    if (preview.report.conflicts.length > 0) {
      // 让选择框留在冲突页后面，避免它一边收起一边弹出新弹窗造成抖动。
      promptBehindConflict.value = true;
      showConflictReport(preview.report);
      schedulePromptClose();
      return;
    }
    visible.value = false;
    const result = await mergeV2Snapshot(latest.value.snapshot);
    report.value = result.report;
    if (result.report.conflicts.length > 0) {
      showConflictReport(result.report);
      return;
    }
    markDismissed(latest.value);
    showNext();
    await showSalaryReview(result.salary_review);
    ElMessage.success(L10n.sync_v2_merge_done);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.sync_v2_failed);
  } finally {
    merging.value = false;
  }
}

async function applyConflicts() {
  if (resolving.value || !latest.value) {
    return;
  }
  resolving.value = true;
  try {
    // 无冲突数据与用户选择在同一事务内写入，异常时整体回滚。
    const result = await mergeV2Snapshot(latest.value.snapshot, conflicts.value, choices.value);
    report.value = result.report;
    markDismissed(latest.value);
    conflictsVisible.value = false;
    // 等冲突页 close watcher 处理完，再切下一条，避免把下一条误标记为 dismissed。
    await nextTick();
    showNext();
    await showSalaryReview(result.salary_review);
    ElMessage.success(L10n.sync_v2_merge_done);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.sync_v2_failed);
  } finally {
    resolving.value = false;
  }
}

async function overwrite() {
  if (!latest.value || overwriting.value) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      L10n.sync_v2_overwrite_confirm,
      L10n.sync_v2_overwrite,
      { type: "warning", confirmButtonText: L10n.sync_v2_overwrite, cancelButtonText: L10n.cancel }
    );
  } catch (error) {
    return;
  }
  overwriting.value = true;
  try {
    const result = await overwriteV2Snapshot(latest.value.snapshot);
    markDismissed(latest.value);
    showNext();
    resetSalaryReviewCounts();
    await showSalaryReview(result.salary_review);
    ElMessage.success(L10n.sync_v2_overwrite_done);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.sync_v2_failed);
  } finally {
    overwriting.value = false;
  }
}

function readSalaryReviewIDs(): Set<string> {
  try {
    const value = JSON.parse(localStorage.getItem(salaryReviewIDsKey) || "[]");
    return new Set(Array.isArray(value) ? value.map(String) : []);
  } catch (error) {
    return new Set();
  }
}

function filterReviewedGroups(review: SalaryDuplicateReview): SalaryDuplicateReview {
  const reviewed = readSalaryReviewIDs();
  const groups = review.groups.filter((group) => {
    if (group.syncUuids.length !== group.count) {
      return true;
    }
    return !group.syncUuids.every((id) => reviewed.has(id));
  });
  return {
    groups,
    duplicateCount: groups.reduce((total, group) => total + Math.max(0, group.count - 1), 0),
  };
}

function resetSalaryReviewCounts() {
  try {
    localStorage.removeItem(salaryReviewIDsKey);
  } catch (error) {
    // ignore storage errors
  }
}

function rememberReviewedGroups(reviewedIDs: string[]) {
  const reviewed = readSalaryReviewIDs();
  for (const id of reviewedIDs) {
    reviewed.add(String(id).toUpperCase());
  }
  try {
    localStorage.setItem(salaryReviewIDsKey, JSON.stringify(Array.from(reviewed)));
  } catch (error) {
    // ignore storage errors
  }
}

function resetAndCheckSalaryReview() {
  resetSalaryReviewCounts();
  void checkSalaryReview();
}

async function checkSalaryReview() {
  try {
    const review = await fetchSalaryReview();
    await showSalaryReview(review);
  } catch (error) {
    // 薪资核对是同步后的附加流程，失败不阻塞同步结果。
  }
}

function salaryActionLabel(action: DuplicateAction): string {
  return action === "keep" ? L10n.sync_salary_keep : L10n.sync_salary_merge;
}

function setSalaryReviewAction(group: SalaryDuplicateGroup, action: DuplicateAction) {
  salaryReviewActions.value = {
    ...salaryReviewActions.value,
    [group.key]: action,
  };
}

function setAllSalaryReviewActions(action: DuplicateAction) {
  const next: Record<string, DuplicateAction> = {};
  for (const group of salaryReview.value?.groups || []) {
    next[group.key] = action;
  }
  salaryReviewActions.value = next;
}

async function showSalaryReview(review: SalaryDuplicateReview | null | undefined) {
  if (!review) {
    return;
  }
  const visibleReview = filterReviewedGroups(review);
  if (visibleReview.groups.length === 0) {
    return;
  }
  salaryReview.value = visibleReview;
  const nextActions: Record<string, DuplicateAction> = {};
  for (const group of visibleReview.groups) {
    nextActions[group.key] = "keep";
  }
  salaryReviewActions.value = nextActions;
  await nextTick();
  salaryReviewVisible.value = true;
}

async function applySalaryReview() {
  if (!salaryReview.value || salaryResolving.value) {
    return;
  }
  salaryResolving.value = true;
  const review = salaryReview.value;
  try {
    const actions: Record<string, DuplicateAction> = {};
    for (const group of review.groups) {
      actions[group.key] = salaryReviewActions.value[group.key] || "keep";
    }
    const result = await resolveSalaryReview(review.groups as SalaryDuplicateGroup[], actions);
    rememberReviewedGroups(result.reviewedIDs);
    salaryReviewVisible.value = false;
    salaryReview.value = null;
    salaryReviewActions.value = {};
    notifyCenter.emit(NotifyType.IMPORT_DATA_SUCCESS);
    ElMessage.success(L10n.sync_salary_review_done);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.sync_v2_failed);
  } finally {
    salaryResolving.value = false;
  }
}

function scheduleCheck() {
  if (timer) {
    window.clearTimeout(timer);
  }
  timer = window.setTimeout(() => {
    timer = null;
    void checkRemote();
  }, 1200);
}

async function restoreSelectedSnapshot(event: Event) {
  const detail = (event as CustomEvent).detail || {};
  const snapshot = String(detail.snapshot || "");
  if (!snapshot) {
    return;
  }
  try {
    const list = await fetchV2Snapshots();
    const target = list.find((item) => item.snapshot === snapshot);
    if (!target) {
      ElMessage.info(L10n.sync_v2_no_remote);
      return;
    }
    latest.value = target;
    if (!target.has_conflicts) {
      // record-backup 不在列表阶段预计算；选中恢复时再判断，有冲突同样给一键覆盖入口。
      const preview = await previewV2Snapshot(target.snapshot);
      report.value = preview.report;
      if (preview.report.conflicts.length > 0) {
        visible.value = true;
        return;
      }
    } else {
      // 有冲突先给用户一个一键覆盖的机会，不需要先进入逐项合并页。
      visible.value = true;
      return;
    }
    await merge();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.sync_v2_failed);
  }
}

onMounted(() => {
  void checkSalaryReview();
  scheduleCheck();
  window.addEventListener("focus", scheduleCheck);
  window.addEventListener("record-sync-settings-changed", scheduleCheck);
  window.addEventListener("record-sync-restore-v2", restoreSelectedSnapshot);
  window.addEventListener("record-sync-salary-review", checkSalaryReview);
  window.addEventListener("record-sync-salary-review-reset", resetAndCheckSalaryReview);
  // 主进程只在自动同步开启时发送 v2-check，关闭后不会再触发远端扫描。
  unsubscribeCloudSync = (window.electron.ipcRenderer.on as any)(
    IpcType.CLOUD_SYNC_EVENT,
    (payload: any) => {
      if (payload && payload.type === "v2-check") {
        scheduleCheck();
      }
    }
  );
});

onBeforeUnmount(() => {
  if (promptCloseTimer) {
    window.clearTimeout(promptCloseTimer);
    promptCloseTimer = null;
  }
  document.body.classList.remove("sync-v2-conflict-lock");
  window.removeEventListener("focus", scheduleCheck);
  window.removeEventListener("record-sync-settings-changed", scheduleCheck);
  window.removeEventListener("record-sync-restore-v2", restoreSelectedSnapshot);
  window.removeEventListener("record-sync-salary-review", checkSalaryReview);
  window.removeEventListener("record-sync-salary-review-reset", resetAndCheckSalaryReview);
  if (unsubscribeCloudSync) {
    unsubscribeCloudSync();
    unsubscribeCloudSync = null;
  }
  if (timer) {
    window.clearTimeout(timer);
    timer = null;
  }
});
</script>

<style scoped>
.sync-v2-source {
  padding: 12px 14px;
  background: #f7f7fb;
  border: 1px solid #ebecf0;
  border-radius: 10px;
  margin-bottom: 12px;
}

.source-title {
  font-size: 14px;
  font-weight: 600;
  color: #232733;
}

.source-meta {
  display: flex;
  gap: 12px;
  margin-top: 5px;
  color: #8b92a2;
  font-size: 12px;
}

.sync-v2-message {
  margin: 0;
  color: #5a6274;
  font-size: 13px;
  line-height: 1.7;
}

.sync-v2-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.sync-v2-actions :deep(.el-button) {
  min-width: 112px;
}

.sync-v2-actions :deep(.prompt-overwrite) {
  min-width: 150px;
}

.conflict-note {
  padding: 11px 13px;
  margin-bottom: 10px;
  color: #6e7686;
  background: #f7f7fb;
  border: 1px solid #ebecf0;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.6;
}

.conflict-note-main {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 5px;
}

.conflict-note-main strong {
  color: #303543;
  font-weight: 600;
}

.conflict-note-tip {
  margin-top: 4px;
  color: #8b92a2;
  font-size: 11px;
}

.conflict-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.selected-progress {
  color: #6e7686;
  font-size: 12px;
}

.tool-spacer {
  flex: 1;
}

.conflict-list {
  max-height: 56vh;
  overflow: auto;
  padding-right: 4px;
}

.conflict-entity {
  margin-bottom: 12px;
  background: #ffffff;
  border: 1px solid #e7e9ef;
  border-radius: 11px;
  overflow: hidden;
}

.entity-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 13px;
  background: #fafbfc;
  border-bottom: 1px solid #eef0f4;
}

.entity-type {
  flex: 0 0 auto;
}

.entity-copy {
  flex: 1;
  min-width: 0;
}

.entity-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 24px;
}

.entity-title {
  color: #232733;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.entity-title-row :deep(.el-tag) {
  flex: 0 0 auto;
  height: 20px;
  padding: 0 6px;
  line-height: 18px;
  font-size: 11px;
}

.entity-meta {
  margin-top: 2px;
  color: #8b92a2;
  font-size: 11px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.preview-tag {
  flex: 0 0 auto;
  padding: 2px 7px;
  color: #6c5dd3;
  background: #f3f0ff;
  border: 1px solid #ded9fb;
  border-radius: 10px;
  font-size: 10px;
  white-space: nowrap;
}

.entity-count {
  flex: 0 0 auto;
  padding: 2px 7px;
  color: #b45309;
  background: #fff7ed;
  border: 1px solid #fed7aa;
  border-radius: 10px;
  font-size: 11px;
  white-space: nowrap;
}

.conflict-field {
  padding: 11px 13px 13px;
  border-top: 1px solid #f1f2f5;
}

.conflict-field:first-of-type {
  border-top: 0;
}

.field-line {
  display: flex;
  align-items: center;
  gap: 7px;
}

.field-name {
  color: #303543;
  font-size: 12px;
  font-weight: 600;
}

.field-current {
  margin-left: auto;
  color: #8b92a2;
  font-size: 11px;
}

.compare-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px minmax(0, 1fr);
  align-items: stretch;
  gap: 8px;
  margin-top: 8px;
}

.source-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
  padding: 9px 10px;
  color: inherit;
  font: inherit;
  text-align: left;
  background: #ffffff;
  border: 1px solid #e1e4ea;
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.source-card:hover {
  border-color: #aeb9d6;
}

.source-card.local.selected {
  background: #f4f7ff;
  border-color: #4f7cff;
  box-shadow: 0 0 0 2px rgba(79, 124, 255, 0.14);
}

.source-card.remote {
  background: #fcfbff;
}

.source-card.remote.selected {
  background: #f7f3ff;
  border-color: #8b5cf6;
  box-shadow: 0 0 0 2px rgba(139, 92, 246, 0.14);
}

.source-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #8b92a2;
  font-size: 10px;
  line-height: 1.3;
}

.source-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  background: #c3c8d2;
  border-radius: 50%;
}

.source-card.local.selected .source-dot {
  background: #4f7cff;
}

.source-card.remote.selected .source-dot {
  background: #8b5cf6;
}

.selected-mark {
  margin-left: auto;
  color: #4f7cff;
  font-size: 12px;
  font-weight: 700;
}

.source-card.remote .selected-mark {
  color: #8b5cf6;
}

.source-card-value {
  margin-top: 6px;
  color: #232733;
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.vs-badge {
  align-self: center;
  color: #b0b5c0;
  font-size: 10px;
  font-weight: 600;
  text-align: center;
}

.conflict-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
}

.footer-tip {
  color: #9aa0ad;
  font-size: 11px;
}

.footer-actions {
  display: flex;
  gap: 8px;
}
  :global(body.sync-v2-conflict-lock) {
    overflow: hidden !important;
  }
.salary-review-copy p {
  margin: 0 0 8px;
}

.salary-review-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.salary-review-count {
  color: #8a8f99;
  font-size: 12px;
}

.salary-review-bulk {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.salary-review-bulk :deep(.el-button) {
  min-width: 0;
  margin-left: 0;
}

.salary-review-legend {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 11px;
  margin-bottom: 4px;
  border-radius: 8px;
  background: #f7f8fb;
  color: #7b8290;
  font-size: 12px;
  line-height: 1.55;
}

.salary-review-legend strong {
  margin-right: 2px;
  color: #4e5666;
  font-weight: 600;
}

.salary-review-hint {
  margin: 0 0 6px !important;
  color: #9aa0ad;
  font-size: 12px;
}

.salary-review-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 340px;
  overflow-y: auto;
  margin-top: 10px;
  padding-right: 2px;
}

.salary-review-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid #eef0f3;
  border-radius: 8px;
  background: #fafbfc;
}

.salary-review-entity {
  flex: 0 0 auto;
  padding: 2px 6px;
  border-radius: 6px;
  background: #edf3ff;
  color: #2e6bd6;
  font-size: 11px;
}

.salary-review-item-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.salary-review-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #323844;
  font-size: 13px;
}

.salary-review-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #8a8f99;
  font-size: 11px;
}

.salary-review-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
}

.salary-action {
  height: 26px;
  padding: 0 9px;
  border: 1px solid #dfe3ea;
  border-radius: 6px;
  background: #fff;
  color: #6e7686;
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.salary-action:hover {
  border-color: #b9c6e8;
  color: #2e6bd6;
}

.salary-action.keep.selected {
  border-color: #9db4e8;
  background: #edf3ff;
  color: #2e6bd6;
}

.salary-action.merge.selected {
  border-color: #f0c77a;
  background: #fff7e6;
  color: #b26a00;
}

.salary-review-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.salary-review-footer-tip {
  flex: 1;
  min-width: 0;
  color: #9aa0ad;
  font-size: 12px;
  line-height: 1.5;
}

.salary-review-footer-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
}

.salary-review-footer-actions :deep(.el-button) {
  min-width: 76px;
  margin-left: 0;
}

</style>
