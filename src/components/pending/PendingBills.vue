<template>
  <button v-if="items.length > 0 && !panelOpen" class="pending-fab" type="button" @click="openPanel">
    <el-icon><Bell /></el-icon>
    <span>待确认</span>
    <span class="pending-count">{{ items.length }}</span>
  </button>

  <section
    v-if="panelOpen"
    ref="panelRef"
    class="pending-panel"
    :class="{ 'is-dragging': dragging }"
    :style="panelStyle"
  >
    <header class="pending-header" @pointerdown="startDrag">
      <div class="pending-heading">
        <span class="pending-accent"><el-icon><Bell /></el-icon></span>
        <div class="pending-heading-text">
          <span class="pending-title">待确认账单</span>
          <span class="pending-subtitle">核对后加入账本</span>
        </div>
      </div>
      <span class="pending-total">{{ items.length }}</span>
      <button class="pending-close" type="button" aria-label="关闭" :disabled="confirming" @click="closePanel">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M3.2 3.2l9.6 9.6M12.8 3.2l-9.6 9.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>
    </header>

    <div class="pending-body">
      <div v-if="items.length === 0" class="pending-empty">暂无待确认账单</div>
      <article
        v-for="item in items"
        :key="item.id"
        class="pending-card"
        :class="{ 'is-income': item.typeRaw === 'income' }"
      >
        <div class="pending-row pending-row-main">
          <el-date-picker
            :model-value="dateValue(item)"
            type="date"
            size="small"
            value-format="x"
            format="YYYY-MM-DD"
            :clearable="false"
            :teleported="false"
            class="pending-date"
            @update:model-value="updateDate(item, $event)" />
          <el-select
            v-model="item.typeRaw"
            size="small"
            class="pending-type"
            :teleported="false"
            @change="touch(item)">
            <el-option value="expense" :label="L10n.expense" />
            <el-option value="income" :label="L10n.income" />
          </el-select>
          <div class="pending-amount-wrap">
            <span class="pending-currency">¥</span>
            <el-input-number
              :model-value="item.amount"
              size="small"
              :min="0"
              :precision="2"
              :controls="false"
              class="pending-amount"
              @update:model-value="updateAmount(item, $event)" />
          </div>
          <button class="pending-remove" type="button" aria-label="删除" title="删除" :disabled="confirming" @click="removeItem(item)">
            <el-icon><Delete /></el-icon>
          </button>
        </div>

        <div class="pending-row pending-row-meta">
          <el-select
            v-model="item.category"
            size="small"
            filterable
            class="pending-category"
            :teleported="false"
            @change="onCategoryChange(item)">
            <el-option v-for="category in categoryOptions" :key="category.label" :label="category.label" :value="category.label" />
          </el-select>
          <el-select
            v-model="item.subCategory"
            size="small"
            filterable
            class="pending-subcategory"
            :teleported="false"
            @change="touch(item)">
            <el-option v-for="sub in subOptions(item)" :key="sub.label" :label="sub.label" :value="sub.label" />
          </el-select>
        </div>

        <div class="pending-row pending-row-note">
          <el-input
            v-model="item.remark"
            size="small"
            placeholder="备注 / 商户"
            class="pending-remark"
            @change="touch(item)" />
          <el-button type="primary" size="small" class="pending-add" :disabled="confirming" @click="confirmItem(item)">
            <el-icon class="pending-add-icon"><Plus /></el-icon>
            <span>添加</span>
          </el-button>
        </div>
      </article>
    </div>

    <footer class="pending-footer">
      <span class="pending-hint">共 {{ items.length }} 条待核对</span>
      <el-button type="primary" size="small" :disabled="items.length === 0 || confirming" @click="confirmAll">全部添加</el-button>
      <el-button size="small" :disabled="confirming" @click="closePanel">关闭</el-button>
    </footer>
  </section>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { Bell, Delete, Plus } from "@element-plus/icons-vue";
import L10n from "@/configs/L10n.json";
import { PendingBillItem } from "@/models/PendingBill";
import { CategoryItem, getCategories } from "@/configs/CategoryParser";
import {
  confirmPendingBill,
  deletePendingBill,
  fetchPendingBills,
  savePendingBills,
} from "@/utils/PendingBillsManager";
import { notifyCenter, NotifyType } from "@/utils/NotifyCenter";
import { IpcType } from "@/models/IpcResponse";

const items = ref<PendingBillItem[]>([]);
const panelOpen = ref(false);
const categoryOptions = ref<CategoryItem[]>(getCategories());
const panelPosition = ref({ x: 0, y: 0 });
const positionReady = ref(false);
const dragging = ref(false);
const confirming = ref(false);
const panelRef = ref<HTMLElement | null>(null);
let dragX = 0;
let dragY = 0;
let dragTargetX = 0;
let dragTargetY = 0;
let dragWidth = 0;
let dragHeight = 0;
let dragFrame = 0;
let startX = 0;
let startY = 0;

const panelStyle = computed(() => ({
  transform: `translate3d(${panelPosition.value.x}px, ${panelPosition.value.y}px, 0)`,
}));

function dateValue(item: PendingBillItem): number {
  const timestamp = new Date(item.date).getTime();
  return isNaN(timestamp) ? Date.now() : timestamp;
}

function subOptions(item: PendingBillItem): { label: string; value: string }[] {
  const category = categoryOptions.value.find((entry) => entry.label === item.category);
  return category && category.children ? category.children : [];
}

function ensurePosition() {
    const width = Math.min(390, window.innerWidth - 24);
    const height = Math.min(560, window.innerHeight - 24);
    panelPosition.value = {
        x: Math.max(12, window.innerWidth - width - 24),
        y: Math.max(12, window.innerHeight - height - 24),
    };
    positionReady.value = true;
}

function openPanel() {
  if (!positionReady.value) {
    ensurePosition();
  }
  panelOpen.value = true;
  window.requestAnimationFrame(() => {
    clampPosition();
    const body = panelRef.value?.querySelector(".pending-body") as HTMLElement | null;
    if (body) {
      body.scrollTop = 0;
    }
  });
}

function closePanel() {
  panelOpen.value = false;
}

function clampPosition() {
    const panel = panelRef.value;
    if (!panel) {
        return;
    }
    const maxX = Math.max(12, window.innerWidth - panel.offsetWidth - 12);
    const maxY = Math.max(12, window.innerHeight - panel.offsetHeight - 12);
    panelPosition.value = {
        x: Math.min(Math.max(12, panelPosition.value.x), maxX),
        y: Math.min(Math.max(12, panelPosition.value.y), maxY),
    };
}

function startDrag(event: PointerEvent) {
    if (event.button !== 0) {
        return;
    }
    const target = event.target as HTMLElement;
    if (target.closest("button, input, .el-select, .el-input, .el-date-editor, .el-button")) {
        return;
    }
    const panel = panelRef.value;
    if (!panel) {
        return;
    }
    const rect = panel.getBoundingClientRect();
    dragX = panelPosition.value.x;
    dragY = panelPosition.value.y;
    dragTargetX = dragX;
    dragTargetY = dragY;
    dragWidth = rect.width;
    dragHeight = rect.height;
    startX = event.clientX;
    startY = event.clientY;
    dragging.value = true;
    window.addEventListener("pointermove", onDrag);
    window.addEventListener("pointerup", stopDrag, { once: true });
    window.addEventListener("pointercancel", stopDrag, { once: true });
    event.preventDefault();
}

function flushDrag() {
    dragFrame = 0;
    const panel = panelRef.value;
    if (panel) {
        panel.style.transform = `translate3d(${dragTargetX}px, ${dragTargetY}px, 0)`;
    }
}

function onDrag(event: PointerEvent) {
    if (!dragging.value) {
        return;
    }
    dragTargetX = Math.min(
        Math.max(12, dragX + event.clientX - startX),
        Math.max(12, window.innerWidth - dragWidth - 12)
    );
    dragTargetY = Math.min(
        Math.max(12, dragY + event.clientY - startY),
        Math.max(12, window.innerHeight - dragHeight - 12)
    );
    if (!dragFrame) {
        dragFrame = requestAnimationFrame(flushDrag);
    }
}

function stopDrag() {
    if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
    }
    dragging.value = false;
    panelPosition.value = { x: dragTargetX, y: dragTargetY };
    window.removeEventListener("pointermove", onDrag);
}

function applyItems(next: PendingBillItem[]) {
  items.value = next;
  if (next.length === 0) {
    panelOpen.value = false;
  }
}

let saveTimer: number | null = null;
function scheduleSave() {
  if (saveTimer) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(async () => {
    saveTimer = null;
    try {
      const result = await savePendingBills(items.value);
      applyItems(result.items);
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
    }
  }, 300);
}

function touch(item: PendingBillItem) {
  item.updatedAt = new Date().toISOString();
  scheduleSave();
}

function updateDate(item: PendingBillItem, value: number | string | null) {
  if (!value) {
    return;
  }
  const date = new Date(Number(value));
  if (!isNaN(date.getTime())) {
    item.date = date.toISOString();
    touch(item);
  }
}

function updateAmount(item: PendingBillItem, value: number | undefined) {
  item.amount = Number(value) || 0;
  touch(item);
}

function onCategoryChange(item: PendingBillItem) {
  const category = categoryOptions.value.find((entry) => entry.label === item.category);
  item.subCategory = category && category.children && category.children[0] ? category.children[0].label : "";
  touch(item);
}

async function removeItem(item: PendingBillItem) {
  if (confirming.value) {
    return;
  }
  try {
    const result = await deletePendingBill(item.id);
    applyItems(result.items);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
  }
}

async function confirmItem(item: PendingBillItem) {
  if (confirming.value) {
    return;
  }
  confirming.value = true;
  try {
    const result = await confirmPendingBill(item.id);
    applyItems(result.items);
    if (result.record) {
      notifyCenter.emit(NotifyType.CREATE_RECORD_SUCCESS, result.record);
      ElMessage.success(L10n.pending_added);
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
  } finally {
    confirming.value = false;
  }
}

async function confirmAll() {
  if (confirming.value) {
    return;
  }
  confirming.value = true;
  const ids = items.value.map((item) => item.id);
  let added = 0;
  try {
    for (const id of ids) {
      try {
        const result = await confirmPendingBill(id);
        applyItems(result.items);
        if (result.record) {
          added += 1;
          notifyCenter.emit(NotifyType.CREATE_RECORD_SUCCESS, result.record);
        }
      } catch (error) {
        ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
        return;
      }
    }
    if (added > 0) {
      ElMessage.success(L10n.pending_added);
    }
  } finally {
    confirming.value = false;
  }
}

async function loadPending() {
  try {
    const result = await fetchPendingBills();
    applyItems(result.items);
  } catch (error) {
    // 没有同步目录或文件时静默
  }
}

let unsubscribe: (() => void) | null = null;

onMounted(() => {
  loadPending();
  categoryOptions.value = getCategories();
  unsubscribe = window.electron.ipcRenderer.on(IpcType.PENDING_BILLS_EVENT, (payload: any) => {
    if (payload && Array.isArray(payload.items)) {
      applyItems(payload.items);
    }
  });
  window.addEventListener("resize", clampPosition);
});

onBeforeUnmount(() => {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  window.removeEventListener("resize", clampPosition);
  window.removeEventListener("pointermove", onDrag);
  window.removeEventListener("pointerup", stopDrag);
  window.removeEventListener("pointercancel", stopDrag);
  if (dragFrame) {
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
  }
  if (saveTimer) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
});
</script>

<style scoped>
.pending-fab {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 3000;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 42px;
  padding: 0 17px;
  color: #ffffff;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  background: linear-gradient(135deg, #7667dd 0%, #6353cf 100%);
  border: none;
  border-radius: 21px;
  box-shadow: 0 10px 24px rgba(99, 83, 207, 0.3);
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}

.pending-fab:hover {
  box-shadow: 0 12px 28px rgba(99, 83, 207, 0.38);
  transform: translateY(-1px);
}

.pending-fab:active {
  transform: translateY(0);
}

.pending-count {
  min-width: 18px;
  padding: 0 5px;
  background-color: rgba(255, 255, 255, 0.22);
  border-radius: 9px;
  font-size: 11px;
  text-align: center;
}

.pending-panel {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 3001;
  display: flex;
  flex-direction: column;
  width: min(390px, calc(100vw - 24px));
  max-height: min(560px, calc(100vh - 24px));
  background-color: #ffffff;
  border: 1px solid rgba(44, 48, 63, 0.08);
  border-radius: 16px;
  box-shadow: 0 24px 64px rgba(27, 31, 39, 0.2), 0 6px 18px rgba(27, 31, 39, 0.08);
  overflow: hidden;
  contain: layout paint;
  will-change: transform;
}

.pending-panel.is-dragging {
  box-shadow: 0 16px 40px rgba(27, 31, 39, 0.18);
}

.pending-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 0 12px 0 14px;
  background: linear-gradient(180deg, #fbfaff 0%, #ffffff 100%);
  border-bottom: 1px solid #f0eef8;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.pending-header:active {
  cursor: grabbing;
}

.pending-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.pending-accent {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 28px;
  height: 28px;
  color: #6c5dd3;
  background-color: #efecfb;
  border-radius: 9px;
  font-size: 15px;
}

.pending-heading-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.pending-title {
  color: #232733;
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

.pending-subtitle {
  color: #9aa0ad;
  font-size: 10px;
  line-height: 14px;
}

.pending-total {
  min-width: 20px;
  margin-left: auto;
  padding: 2px 6px;
  color: #6c5dd3;
  background-color: #efecfb;
  border-radius: 9px;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}

.pending-close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: #7b8190;
  background: transparent;
  border: none;
  border-radius: 8px;
  cursor: pointer;
}

.pending-close:hover:not(:disabled) {
  color: #5a4cc0;
  background-color: #f0edfb;
}

.pending-close:disabled {
  cursor: default;
  opacity: 0.45;
}

.pending-body {
  flex: 1;
  min-height: 0;
  padding: 12px;
  overflow-y: auto;
  background-color: #ffffff;
}

.pending-body::-webkit-scrollbar {
  width: 6px;
}

.pending-body::-webkit-scrollbar-thumb {
  background-color: #dddbe8;
  border-radius: 3px;
}

.pending-body::-webkit-scrollbar-thumb:hover {
  background-color: #c9c5dc;
}

.pending-empty {
  padding: 28px 0;
  color: #9aa0ad;
  font-size: 12px;
  text-align: center;
}

.pending-card {
  position: relative;
  padding: 10px 10px 10px 14px;
  background-color: #fbfbfd;
  border: 1px solid #eef0f5;
  border-radius: 11px;
  box-shadow: 0 1px 2px rgba(17, 24, 39, 0.03);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.pending-card::before {
  position: absolute;
  top: 12px;
  bottom: 12px;
  left: 0;
  width: 3px;
  background-color: #e5484d;
  border-radius: 0 3px 3px 0;
  content: "";
}

.pending-card.is-income::before {
  background-color: #2f9e6e;
}

.pending-card:hover {
  background-color: #ffffff;
  border-color: #e4e0f2;
}

.pending-card + .pending-card {
  margin-top: 10px;
}

.pending-row {
  display: grid;
  align-items: center;
  gap: 8px;
}

.pending-row-main {
  grid-template-columns: 124px 66px minmax(0, 1fr) 26px;
}

.pending-row-main > * {
  min-width: 0;
}

.pending-row-meta {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  width: calc(100% - 34px);
  gap: 10px;
  margin-top: 8px;
}

.pending-row-note {
  grid-template-columns: minmax(0, 1fr) auto;
  margin-top: 8px;
}

.pending-row-main :deep(.pending-date.el-input) {
  width: 124px;
  min-width: 124px;
}

.pending-type {
  width: 66px;
  min-width: 66px;
}

.pending-amount-wrap {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

.pending-currency {
  position: absolute;
  left: 9px;
  z-index: 1;
  color: #8b90a0;
  font-size: 12px;
  font-weight: 600;
  pointer-events: none;
}

.pending-amount {
  width: 100%;
}

.pending-amount :deep(.el-input__inner) {
  padding-left: 23px;
  color: #e5484d;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.pending-card.is-income .pending-amount :deep(.el-input__inner) {
  color: #2f9e6e;
}

.pending-category,
.pending-subcategory,
.pending-remark {
  width: 100%;
  min-width: 0;
}

.pending-remove {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  color: #b6bac5;
  background: transparent;
  border: none;
  border-radius: 7px;
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.pending-remove:hover:not(:disabled) {
  color: #e5484d;
  background-color: #fdecec;
}

.pending-remove:disabled {
  cursor: default;
  opacity: 0.45;
}

.pending-add {
  height: 28px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 12px;
}

.pending-add-icon {
  margin-right: 3px;
}

.pending-footer {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background-color: #fbfbfd;
  border-top: 1px solid #f0eef8;
}

.pending-hint {
  margin-right: auto;
  color: #9aa0ad;
  font-size: 11px;
}
</style>
