<script setup lang="ts">
// RDP 连接弹窗（nyaterm-parity P3-4）：Host/Port/NLA 凭据/分辨率/证书策略。
// 纯 UI：不做连接编排，App.vue 持有会话状态；凭据（用户名/密码/域）不落盘，
// 仅记忆主机参数与桌面偏好。密码经 NLA（CredSSP）走 TLS，安全提示与
// Telnet/VNC 同款常驻（远端可读写会话剪贴板，仅连接可信主机）。
import { reactive, ref, watch } from "vue";
import { TriangleAlert, X } from "@lucide/vue";
import PasswordField from "../../../shared/components/PasswordField.vue";
import { workbenchMessage } from "../../../shared/lib/i18n";
import { loadLastConnectParams, persistLastConnectParams } from "../../connections/lib/connectLastParams";
import { Dialog, DialogContent, DialogTitle } from "../../../shared/ui/dialog/index";

export interface RdpConnectOptions {
  host: string;
  port: number;
  username: string;
  password?: string;
  domain?: string;
  width: number;
  height: number;
  /** TS_UD_CS_CORE DesktopScaleFactor (100 = 1:1, 100..=500). */
  scaleFactor?: number;
  certificatePolicy: "prompt" | "strict" | "accept-temporarily";
  clipboard: boolean;
  scaleMode: "fit" | "stretch" | "actual";
  /** 关闭服务端自动登录（INFO_AUTOLOGON）并要求关闭 NLA：Windows 会停在
   *  登录界面等用户手动输入。用于绕过「卡在请稍等」的服务端会话问题。 */
  interactiveLogon?: boolean;
}

interface Props {
  locale: string;
  open: boolean;
  /** Saved-connection values for the fallback dialog; password is never seeded. */
  seed?: RdpConnectOptions | null;
}
const props = defineProps<Props>();
const emit = defineEmits<{ "update:open": [boolean]; connect: [RdpConnectOptions] }>();

const t = (key: string, values: Record<string, string | number> = {}) =>
  workbenchMessage(props.locale, key, values);

const form = reactive({
  host: "",
  port: "3389",
  username: "",
  password: "",
  domain: "",
  width: "1920",
  height: "1080",
  certificatePolicy: "prompt" as RdpConnectOptions["certificatePolicy"],
  clipboard: true,
  scaleMode: "fit" as RdpConnectOptions["scaleMode"],
  scaleFactor: "100",
  interactiveLogon: false,
});

// 上次连接参数记忆（pluginStore，跨会话保留；凭据类字段（username/password）
// 一律不落盘。domain 是 Windows 域名，非机密，按连接参数一起记忆——与
// sidecar rdp/list 明文回显 domain 的语义一致）。
const RDP_LAST_KEY = "rdp-connect-last";
for (const [key, value] of Object.entries(loadLastConnectParams<RdpConnectOptions>(RDP_LAST_KEY))) {
  if (typeof value === "string" && key in form) (form as unknown as Record<string, unknown>)[key] = value;
  if (typeof value === "boolean" && (key === "clipboard")) form.clipboard = value;
  if (key === "interactiveLogon" && typeof value === "boolean") form.interactiveLogon = value;
  if (key === "certificatePolicy" && (value === "prompt" || value === "strict" || value === "accept-temporarily")) {
    form.certificatePolicy = value;
  }
  if (key === "scaleMode" && (value === "fit" || value === "stretch" || value === "actual")) {
    form.scaleMode = value;
  }
}
// DesktopScaleFactor choices offered by the dialog (ironrdp accepts 100..=500).
const RDP_SCALE_FACTOR_OPTIONS = [100, 125, 150, 175, 200] as const;
function normalizeScaleFactor(value: number): number {
  return RDP_SCALE_FACTOR_OPTIONS.includes(value as (typeof RDP_SCALE_FACTOR_OPTIONS)[number]) ? value : 100;
}
if (!RDP_SCALE_FACTOR_OPTIONS.includes(Number(form.scaleFactor) as (typeof RDP_SCALE_FACTOR_OPTIONS)[number])) {
  form.scaleFactor = "100";
}
function persistLastRdpForm() {
  persistLastConnectParams(RDP_LAST_KEY, {
    host: form.host,
    port: form.port,
    domain: form.domain,
    width: form.width,
    height: form.height,
    scaleFactor: form.scaleFactor,
    certificatePolicy: form.certificatePolicy,
    clipboard: form.clipboard,
    scaleMode: form.scaleMode,
    interactiveLogon: form.interactiveLogon,
  });
}

// 桌面尺寸门限（与 sidecar validate_desktop_size 同界：640x480..3840x2160）。
const MIN_WIDTH = 640;
const MAX_WIDTH = 3840;
const MIN_HEIGHT = 480;
const MAX_HEIGHT = 2160;

const hostError = ref(false);
const sizeError = ref(false);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    hostError.value = false;
    sizeError.value = false;
    // 取消后残留的密码属于上一个主机：每次打开先清，避免误发给新目标。
    form.password = "";
    // A fallback dialog for a saved connection must show its host/credentials;
    // last-used preferences only fill what the connection does not provide.
    // 优先级：连接配置（seed）> 上次弹窗参数（rdp-connect-last）。有 seed 时
    // 一切以连接配置为准；纯弹窗（无保存连接）才沿用上次参数。
    const seed = props.seed;
    if (!seed) return;
    form.host = seed.host;
    form.port = String(seed.port || 3389);
    form.username = seed.username;
    form.domain = seed.domain ?? "";
    form.width = String(seed.width);
    form.height = String(seed.height);
    form.scaleFactor = String(normalizeScaleFactor(seed.scaleFactor ?? 100));
    form.certificatePolicy = seed.certificatePolicy;
    form.clipboard = seed.clipboard;
    form.scaleMode = seed.scaleMode;
    form.interactiveLogon = seed.interactiveLogon === true;
  },
  { immediate: true },
);

function parsePort(raw: string): number {
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3389;
}

function parseDimension(raw: string, min: number, max: number, fallback: number): number {
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function submit() {
  const host = form.host.trim();
  if (!host) {
    hostError.value = true;
    return;
  }
  const width = parseDimension(form.width, MIN_WIDTH, MAX_WIDTH, 1280);
  const height = parseDimension(form.height, MIN_HEIGHT, MAX_HEIGHT, 800);
  if (!Number.isInteger(Number(form.width)) || !Number.isInteger(Number(form.height))) {
    sizeError.value = true;
    return;
  }
  if (width !== Number(form.width) || height !== Number(form.height)) {
    sizeError.value = true;
    return;
  }
  const port = parsePort(form.port);
  persistLastRdpForm();
  emit("update:open", false);
  emit("connect", {
    host,
    port,
    username: form.username.trim(),
    // 交互式登录不把表单密码交给下游：凭据在 Windows 登录界面输入（sidecar 也会
    // 在 autologon=false 时忽略/丢弃密码，两处一致）。
    ...(form.password && !form.interactiveLogon ? { password: form.password } : {}),
    ...(form.domain.trim() ? { domain: form.domain.trim() } : {}),
    width,
    height,
    scaleFactor: normalizeScaleFactor(Number(form.scaleFactor)),
    certificatePolicy: form.certificatePolicy,
    clipboard: form.clipboard,
    scaleMode: form.scaleMode,
    interactiveLogon: form.interactiveLogon,
  });
  form.password = "";
}
</script>

<template>
  <Dialog :open="open" @update:open="(open) => emit('update:open', open)">
    <DialogContent class="modal small-modal connect-modal" @escape-key-down.prevent>
      <header>
        <DialogTitle>{{ t("rdp.dialogTitle") }}</DialogTitle>
        <button :title="t('close')" :aria-label="t('close')" class="icon-button" @click="emit('update:open', false)"><X /></button>
      </header>
      <p class="muted vnc-security-note"><TriangleAlert class="h-3.5 w-3.5" />{{ t("rdp.security") }}</p>
      <div class="vnc-form-grid">
        <label class="settings-field">
          <span>{{ t("rdp.host") }}</span>
          <input v-model="form.host" class="mono" :placeholder="t('rdp.hostPlaceholder')" spellcheck="false" :aria-invalid="hostError" @keydown.enter="submit" @input="hostError = false" />
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.port") }}</span>
          <input v-model="form.port" class="mono" inputmode="numeric" spellcheck="false" @keydown.enter="submit" />
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.username") }}</span>
          <input v-model="form.username" class="mono" autocomplete="off" spellcheck="false" :placeholder="t('rdp.usernamePlaceholder')" @keydown.enter="submit" />
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.password") }}</span>
          <PasswordField v-model="form.password" :placeholder="t('rdp.passwordHint')" @keydown.enter="submit" :t="t" />
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.domain") }}</span>
          <input v-model="form.domain" class="mono" autocomplete="off" spellcheck="false" :placeholder="t('rdp.domainHint')" @keydown.enter="submit" />
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.desktopSize") }}</span>
          <div class="rdp-size-row">
            <input v-model="form.width" class="mono" inputmode="numeric" :placeholder="t('rdp.width')" spellcheck="false" :aria-invalid="sizeError" @keydown.enter="submit" @input="sizeError = false" />
            <span class="rdp-size-x">×</span>
            <input v-model="form.height" class="mono" inputmode="numeric" :placeholder="t('rdp.height')" spellcheck="false" :aria-invalid="sizeError" @keydown.enter="submit" @input="sizeError = false" />
          </div>
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.certPolicy") }}</span>
          <select v-model="form.certificatePolicy">
            <option value="prompt">{{ t("rdp.certPolicy.prompt") }}</option>
            <option value="strict">{{ t("rdp.certPolicy.strict") }}</option>
            <option value="accept-temporarily">{{ t("rdp.certPolicy.acceptTemporarily") }}</option>
          </select>
        </label>
        <label class="settings-field">
          <span>{{ t("rdp.scaleMode") }}</span>
          <select v-model="form.scaleMode">
            <option value="fit">{{ t("rdp.scaleMode.fit") }}</option>
            <option value="stretch">{{ t("rdp.scaleMode.stretch") }}</option>
            <option value="actual">{{ t("rdp.scaleMode.actual") }}</option>
          </select>
        </label>
        <label class="settings-field" :title="t('rdp.scaleFactorHint')">
          <span>{{ t("rdp.scaleFactor") }}</span>
          <select v-model="form.scaleFactor" data-testid="rdp-scale-factor">
            <option v-for="factor in RDP_SCALE_FACTOR_OPTIONS" :key="factor" :value="String(factor)">{{ factor }}%</option>
          </select>
        </label>
      </div>
      <label class="rdp-clipboard-toggle">
        <input v-model="form.clipboard" type="checkbox" data-testid="rdp-clipboard" />
        <span>{{ t("rdp.clipboard") }}</span>
      </label>
      <label class="rdp-clipboard-toggle" :title="t('rdp.interactiveLogonHint')">
        <input v-model="form.interactiveLogon" type="checkbox" data-testid="rdp-interactive-logon" />
        <span>{{ t("rdp.interactiveLogon") }}</span>
      </label>
      <p v-if="form.interactiveLogon" class="muted vnc-security-note">
        <TriangleAlert class="h-3.5 w-3.5" />{{ t("rdp.interactiveLogonHint") }}
      </p>
      <p v-if="sizeError" class="muted vnc-password-error">{{ t("rdp.sizeError") }}</p>
      <footer>
        <button @click="emit('update:open', false)">{{ t("cancel") }}</button>
        <button class="primary-button" @click="submit">{{ t("rdp.connect") }}</button>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
/* 弹窗沿用 VNC 连接表单的布局类（vnc-security-note / vnc-form-grid /
   vnc-password-error 语义相同），仅补充 RDP 特有的尺寸行与剪贴板开关。 */
.vnc-security-note {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 0;
  border: 1px solid color-mix(in srgb, var(--warning) 34%, var(--card-border));
  border-radius: var(--radius-sm);
  padding: 7px 9px;
  background: color-mix(in srgb, var(--warning) 8%, transparent);
  color: var(--muted-foreground);
  font-size: var(--text-2xs);
  line-height: 1.5;
}
.vnc-security-note svg {
  flex: 0 0 14px;
  margin-top: 1px;
  color: var(--warning, #b45309);
}
.vnc-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 12px;
  margin-bottom: 4px;
}
.vnc-password-error {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--danger, #dc2626);
}
.rdp-size-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.rdp-size-row input {
  min-width: 0;
  width: 100%;
}
.rdp-size-x {
  flex: none;
  color: var(--muted-foreground, #888);
}
.rdp-clipboard-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 6px 0 2px;
  color: var(--foreground);
  font-size: var(--text-sm);
  cursor: pointer;
}
</style>
