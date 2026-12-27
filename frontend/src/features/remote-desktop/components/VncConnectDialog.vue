<script setup lang="ts">
// VNC 连接弹窗（nyaterm-parity P2 2d）：Host/Port/密码/缩放模式。
// 纯 UI：不做连接编排，App.vue 持有会话状态；密码 ≤8 字符是 classic VNC
// 认证的协议上限（sidecar 也会拒绝），明文安全提示与 Telnet 同款常驻。
import { reactive, ref, watch } from "vue";
import { TriangleAlert, X } from "@lucide/vue";
import PasswordField from "../../../shared/components/PasswordField.vue";
import { workbenchMessage } from "../../../shared/lib/i18n";
import { loadLastConnectParams, persistLastConnectParams } from "../../connections/lib/connectLastParams";
import { Dialog, DialogContent, DialogTitle } from "../../../shared/ui/dialog/index";
import type { VncScaleMode } from "../lib/vncFrame";

export interface VncConnectOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  scaleMode: VncScaleMode;
  /** View-only mode: backend drops keyboard/pointer/wheel input. */
  readOnly?: boolean;
  /** Dialog path carries explicit input; never merge lifecycle credentials. */
  useStoredCredentials?: boolean;
}

interface Props {
  locale: string;
  open: boolean;
  /** Connection record hints (host/account) used when the form is still empty. */
  seed?: { host?: string; port?: number; username?: string };
}
const props = defineProps<Props>();
const emit = defineEmits<{ "update:open": [boolean]; connect: [VncConnectOptions] }>();

const t = (key: string, values: Record<string, string | number> = {}) =>
  workbenchMessage(props.locale, key, values);

const form = reactive({
  host: "",
  port: "5900",
  username: "",
  password: "",
  scaleMode: "fit" as VncConnectOptions["scaleMode"],
  readOnly: false,
});

// 上次连接参数记忆（pluginStore，跨会话保留；VNC 密码不落盘）。
const VNC_LAST_KEY = "vnc-connect-last";
for (const [key, value] of Object.entries(loadLastConnectParams<VncConnectOptions>(VNC_LAST_KEY))) {
  if (typeof value === "string" && key in form) (form as unknown as Record<string, unknown>)[key] = value;
  if (key === "readOnly" && typeof value === "boolean") form.readOnly = value;
}
function persistLastVncForm() {
  persistLastConnectParams(VNC_LAST_KEY, {
    host: form.host,
    port: form.port,
    username: form.username,
    scaleMode: form.scaleMode,
    readOnly: form.readOnly,
  });
}
const hostError = ref(false);
const passwordError = ref(false);

watch(
  () => props.open,
  (open) => {
    if (open) {
      hostError.value = false;
      passwordError.value = false;
      // The direct-start path may only know the connection record (host and
      // macOS account); prefill them so the user only types the password.
      // Scope the remembered username to the host: never carry it across Macs.
      if (props.seed?.host) {
        if (form.host !== props.seed.host) {
          form.host = props.seed.host;
          form.username = props.seed.username ?? "";
          form.password = "";
        } else if (!form.username && props.seed.username) {
          form.username = props.seed.username;
        }
        // Port comes from the connection record even when the host matches;
        // otherwise a remembered 5901/other port can target another service.
        if (props.seed.port && props.seed.port > 0) form.port = String(props.seed.port);
      }
    } else {
      form.password = "";
      passwordError.value = false;
    }
  },
);

// Editing the host invalidates both the previous account and its password.
watch(
  () => form.host,
  (host, previous) => {
    if (!previous || host === previous) return;
    form.username = props.seed?.host === host ? (props.seed.username ?? "") : "";
    form.password = "";
  },
);

function submit() {
  const host = form.host.trim();
  if (!host) {
    hostError.value = true;
    return;
  }
  // classic VNC-Auth 密码按字节计最多 8；填写 macOS 账号时走 Apple ARD，
  // 使用正常长度的账号密码，不再受 8 字节限制。
  if (!form.username.trim() && new TextEncoder().encode(form.password).length > 8) {
    passwordError.value = true;
    return;
  }
  const port = Number.parseInt(form.port, 10);
  persistLastVncForm();
  emit("update:open", false);
  emit("connect", {
    host,
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 5900,
    scaleMode: form.scaleMode,
    readOnly: form.readOnly,
    ...(form.username.trim() ? { username: form.username.trim() } : {}),
    ...(form.password ? { password: form.password } : {}),
    useStoredCredentials: false,
  });
  form.password = "";
}
</script>

<template>
  <Dialog :open="open" @update:open="(open) => emit('update:open', open)">
    <DialogContent class="modal small-modal connect-modal" @escape-key-down.prevent>
      <header>
        <DialogTitle>{{ t("vnc.dialogTitle") }}</DialogTitle>
        <button :title="t('close')" :aria-label="t('close')" class="icon-button" @click="emit('update:open', false)"><X /></button>
      </header>
      <p class="muted vnc-security-note"><TriangleAlert class="h-3.5 w-3.5" />{{ t("vnc.security") }}</p>
      <div class="vnc-form-grid">
        <label class="settings-field">
          <span>{{ t("vnc.host") }}</span>
          <input v-model="form.host" class="mono" :placeholder="t('vnc.hostPlaceholder')" spellcheck="false" :aria-invalid="hostError" @keydown.enter="submit" @input="hostError = false" />
        </label>
        <label class="settings-field">
          <span>{{ t("vnc.port") }}</span>
          <input v-model="form.port" class="mono" inputmode="numeric" spellcheck="false" @keydown.enter="submit" />
        </label>
        <label class="settings-field">
          <span>{{ t("vnc.username") }}</span>
          <input v-model="form.username" class="mono" :placeholder="t('vnc.usernameHint')" spellcheck="false" autocomplete="username" @keydown.enter="submit" />
        </label>
        <label class="settings-field">
          <span>{{ t("vnc.password") }}</span>
          <PasswordField v-model="form.password" :placeholder="t('vnc.passwordHint')" :aria-invalid="passwordError" @keydown.enter="submit" @input="passwordError = false" :t="t" />
        </label>
        <label class="settings-field">
          <span>{{ t("vnc.scaleMode") }}</span>
          <select v-model="form.scaleMode">
            <option value="fit">{{ t("vnc.scaleMode.fit") }}</option>
            <option value="cover">{{ t("vnc.scaleMode.cover") }}</option>
            <option value="stretch">{{ t("vnc.scaleMode.stretch") }}</option>
            <option value="actual">{{ t("vnc.scaleMode.actual") }}</option>
          </select>
        </label>
      </div>
      <label class="vnc-readonly-toggle" :title="t('vnc.readOnlyHint')">
        <input v-model="form.readOnly" type="checkbox" data-testid="vnc-read-only" />
        <span>{{ t("vnc.readOnly") }}</span>
      </label>
      <p v-if="passwordError" class="muted vnc-password-error">{{ t("vnc.passwordError") }}</p>
      <p class="muted vnc-password-hint">{{ t("vnc.rememberHint") }}</p>
      <footer>
        <button @click="emit('update:open', false)">{{ t("cancel") }}</button>
        <button class="primary-button" @click="submit">{{ t("vnc.connect") }}</button>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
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
.vnc-readonly-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 6px 0 2px;
  color: var(--foreground);
  font-size: var(--text-sm);
  cursor: pointer;
}
</style>
