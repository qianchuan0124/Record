<template>
  <div class="create-table">
    <div class="total-container">
      <img class="all-account-img" src="@/assets/all_account_icon.svg" />
      <div class="total-text">
        <div class="total-item">
          <span class="total-label">{{ L10n.income }}</span>
          <span class="income-span" :title="allIncome">{{ allIncome }}</span>
        </div>
        <div class="total-item">
          <span class="total-label">{{ L10n.expense }}</span>
          <span class="expend-span" :title="allExpend">{{ allExpend }}</span>
        </div>
      </div>
    </div>
    <div class="action-container">
      <div class="center-input">
        <div class="top-input">
          <CreateButton
            ref="categoryButton"
            button-type="category"
            custom-width="auto"
            size="large"></CreateButton>
          <CreateButton
            ref="typeButton"
            button-type="type"
            size="large"
            custom-width="auto"></CreateButton>
          <CreateButton
            ref="amountButton"
            button-type="amount"
            custom-width="auto"
            size="large"></CreateButton>
        </div>
        <div class="bottom-input">
          <CreateButton
            ref="timeButton"
            button-type="time"
            custom-width="auto"
            size="large"></CreateButton>
          <CreateButton
            ref="remarkButton"
            class="remark-field"
            button-type="remark"
            custom-width="auto"
            size="large"></CreateButton>
        </div>
      </div>
      <div class="right-action">
        <button
          class="create-primary"
          type="button"
          :disabled="submitting"
          @click="createRecord">
          <el-icon class="create-icon"><Plus /></el-icon>
          <span>{{ L10n.create }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, ComponentPublicInstance, onMounted, onDeactivated, onUnmounted } from "vue";
import { Plus } from "@element-plus/icons-vue";
import CreateButton from "@/components/utils/CreateButton.vue";
import L10n from "@/configs/L10n.json";
import { ElMessage } from "element-plus";
import { notifySuccess } from "@/utils/GlobalErrorHandler";
import {
  asyncCreateRecord,
  fetchTotalAmount,
  logInfo,
} from "@/utils/DataCenter";
import {
  notifyCenter,
  NotifyType,
  sendRecordChangeNotify,
} from "@/utils/NotifyCenter";

type CreateButtonType = ComponentPublicInstance<typeof CreateButton>;

const categoryButton = ref<CreateButtonType | null>(null);

const typeButton = ref<CreateButtonType | null>(null);

const amountButton = ref<CreateButtonType | null>(null);

const timeButton = ref<CreateButtonType | null>(null);

const remarkButton = ref<CreateButtonType | null>(null);

const allIncome = ref<string>("");
const allExpend = ref<string>("");
// 提交中标记，防止连点重复创建账单
const submitting = ref<boolean>(false);

async function createRecord() {
  // 上一次提交未完成时，直接忽略后续点击
  if (submitting.value) {
    return;
  }
  const category = categoryButton.value?.getCurrentValue()[0];
  const subCategory = categoryButton.value?.getCurrentValue()[1];
  const type = typeButton.value?.getCurrentValue();
  const amount = amountButton.value?.getCurrentValue();
  const date = timeButton.value?.getCurrentValue();
  const remark = remarkButton.value?.getCurrentValue();
  const id = 0;
  const isDeleted = false;
  logInfo(
    "will create record catrgoey: " +
      category +
      " type: " +
      type +
      " amount: " +
      amount +
      " date: " +
      date +
      " reamrk: " +
      remark
  );
  // 获取返回的内容进一步处理
  const record = {
    id,
    category,
    subCategory,
    type,
    amount,
    date,
    remark,
    isDeleted,
  };

  submitting.value = true;
  try {
    await asyncCreateRecord(record);
    categoryButton.value?.cleanValue();
    typeButton.value?.cleanValue();
    amountButton.value?.cleanValue();
    timeButton.value?.cleanValue();
    remarkButton.value?.cleanValue();
    sendRecordChangeNotify(NotifyType.CREATE_RECORD_SUCCESS, record);
    notifySuccess(L10n.create_success);
  } catch (error) {
    if (error instanceof Error) {
      ElMessage.error(error.message);
    } else {
      ElMessage.error(L10n.system_error);
    }
  } finally {
    // 无论成功或失败都复位，避免异常时一直无法再次提交
    submitting.value = false;
  }
}

function onRecordChanged() {
  updateTotalAmount();
}

async function updateTotalAmount() {
  try {
    const data = await fetchTotalAmount();
    allIncome.value = "+" + data.income.toFixed(2);
    allExpend.value = "-" + data.outcome.toFixed(2);
  } catch (error) {
    if (error instanceof Error) {
      ElMessage.error(error.message);
    } else {
      ElMessage.error(L10n.system_error);
    }
    allIncome.value = "+0.00";
    allExpend.value = "-0.00";
  }
}

function registerNotify() {
  notifyCenter.on(NotifyType.CREATE_RECORD_SUCCESS, () => {
    onRecordChanged();
  });
  notifyCenter.on(NotifyType.UPDATE_RECORD_SUCCESS, () => {
    onRecordChanged();
  });
  notifyCenter.on(NotifyType.DELETE_RECORD_SUCCESS, () => {
    onRecordChanged();
  });

  notifyCenter.on(NotifyType.IMPORT_DATA_SUCCESS, updateTotalAmount);
  notifyCenter.on(NotifyType.OVERVIEW_SETTINGS_CHANGED, updateTotalAmount);
}

function disableNotify() {
  notifyCenter.off(NotifyType.CREATE_RECORD_SUCCESS, onRecordChanged);
  notifyCenter.off(NotifyType.UPDATE_RECORD_SUCCESS, onRecordChanged);
  notifyCenter.off(NotifyType.DELETE_RECORD_SUCCESS, onRecordChanged);
  notifyCenter.off(NotifyType.IMPORT_DATA_SUCCESS, updateTotalAmount);
  notifyCenter.off(NotifyType.OVERVIEW_SETTINGS_CHANGED, updateTotalAmount);
}

onMounted(async () => {
  // 获取总收入和总支出
  updateTotalAmount();
  registerNotify();
});

onUnmounted(() => {
  disableNotify();
});

onDeactivated(() => {
  disableNotify();
});
</script>

<style scoped>
.create-table {
  display: flex;
  align-items: center;
  width: 100%;
  margin-bottom: 12px;
  padding: 16px 20px;
  background-color: white;
  border: 1px solid #ebecf0;
  border-radius: 12px;
}

.total-container {
  display: flex;
  align-items: center;
  flex: 0 0 264px;
  min-width: 0;
  gap: 12px;
  padding-right: 20px;
  border-right: 1px solid #ebecf0;
}

.total-text {
  flex: 1;
  min-width: 0;
}

.total-item {
  justify-content: space-between;
}

.income-span,
.expend-span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.all-account-img {
  width: 56px;
  height: 76px;
  object-fit: contain;
}

.total-text {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.total-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.total-label {
  min-width: 24px;
  font-size: 12px;
  color: #5a6274;
}

.income-span,
.expend-span {
  font-size: 20px;
  line-height: 1.2;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.income-span {
  color: #18a472;
}

.expend-span {
  color: #e2434f;
}

.action-container {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 16px;
  min-width: 0;
  padding-left: 20px;
}

.center-input {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 10px;
  min-width: 0;
}

.top-input,
.bottom-input {
  display: grid;
  grid-template-columns: 1.3fr 0.9fr 0.8fr;
  gap: 10px;
  width: 100%;
}

.remark-field {
  grid-column: span 2;
}

.right-action {
  display: flex;
  align-items: stretch;
  align-self: stretch;
  flex: 0 0 auto;
  padding-left: 4px;
}

.create-primary {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 116px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: linear-gradient(135deg, #7a68e0 0%, #5a48c8 100%);
  color: white;
  font-family: inherit;
  font-size: 19px;
  font-weight: 600;
  letter-spacing: 3px;
  cursor: pointer;
  box-shadow: 0 6px 14px rgba(108, 93, 211, 0.22);
  transition: filter 0.15s ease, transform 0.1s ease, box-shadow 0.15s ease;
}

.create-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  box-shadow: 0 8px 18px rgba(108, 93, 211, 0.3);
}

.create-primary:active:not(:disabled) {
  transform: scale(0.98);
}

.create-primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.create-icon {
  font-size: 26px;
}



/* 小屏：压缩总览卡和创建按钮，给中间输入区留更多空间 */
@media (max-width: 1120px) {
  .create-table {
    padding: 12px 14px;
  }

  .total-container {
    flex: 0 0 210px;
    gap: 8px;
    padding-right: 14px;
  }

  .all-account-img {
    width: 40px;
    height: 60px;
  }

  .income-span,
  .expend-span {
    font-size: 15px;
  }

  .action-container {
    gap: 12px;
    padding-left: 14px;
  }

  .create-primary {
    width: 96px;
    font-size: 17px;
    letter-spacing: 2px;
  }

  .create-icon {
    font-size: 22px;
  }
}
</style>
