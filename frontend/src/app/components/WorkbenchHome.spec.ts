// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import WorkbenchHome from "./WorkbenchHome.vue";
import { HOME_RECENT_KEY } from "../lib/homeConnections";
import { pluginStore } from "../../shared/lib/pluginStore";
import { WORKBENCH_ID } from "../../shared/lib/pluginIds";
import { workbenchMessage } from "../../shared/lib/i18n";

const t = (key: string, values?: Record<string, string | number>) => workbenchMessage("en", key, values);

interface StubApi {
  request: ReturnType<typeof vi.fn>;
  invoke: ReturnType<typeof vi.fn>;
  openWorkbench: ReturnType<typeof vi.fn>;
}

function installHostApi(overrides: Partial<StubApi> = {}): StubApi {
  const api: StubApi = {
    request: vi.fn(async () => ({
      connections: [
        { id: "saved-ssh", name: "Saved SSH", providerId: "p", connectionType: "ssh", readOnly: false, connected: true },
        { id: "saved-rdp", name: "Saved RDP", providerId: "p", connectionType: "rdp", readOnly: true },
      ],
    })),
    invoke: vi.fn(async () => ({ success: true })),
    openWorkbench: vi.fn(async () => undefined),
    ...overrides,
  };
  (window as unknown as { dbxPlugin: unknown }).dbxPlugin = api;
  return api;
}

function mountHome(overrides: Partial<Record<string, unknown>> = {}) {
  return mount(WorkbenchHome, {
    props: {
      locale: "en",
      t,
      openConnection: vi.fn(),
      openLocalTerminal: vi.fn(),
      openSettings: vi.fn(),
      ...overrides,
    },
  });
}

beforeEach(() => {
  try {
    pluginStore.removeItem(HOME_RECENT_KEY);
  } catch {
    // ignore
  }
});

afterEach(() => {
  delete (window as unknown as { dbxPlugin?: unknown }).dbxPlugin;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("WorkbenchHome", () => {
  it("renders the welcome hero, quick actions and quick-connect form", async () => {
    installHostApi();
    const wrapper = mountHome();
    await flushPromises();
    expect(wrapper.find(".home-title").text()).toBe(t("home.welcomeTitle"));
    expect(wrapper.findAll(".home-action")).toHaveLength(3);
    expect(wrapper.findAll(".home-proto")).toHaveLength(4);
    expect(wrapper.find(".home-row").exists()).toBe(true);
    wrapper.unmount();
  });

  it("wires local terminal, settings and new connection guidance actions", async () => {
    installHostApi();
    const openLocalTerminal = vi.fn();
    const openSettings = vi.fn();
    const wrapper = mountHome({ openLocalTerminal, openSettings });
    await flushPromises();
    const actions = wrapper.findAll(".home-action");
    await actions[0].trigger("click");
    expect(openLocalTerminal).toHaveBeenCalledTimes(1);
    await actions[2].trigger("click");
    expect(openSettings).toHaveBeenCalledTimes(1);
    await actions[1].trigger("click");
    expect(wrapper.find(".home-note").exists()).toBe(true);
    expect(wrapper.find(".home-note").text()).toContain(t("home.newConnection.title"));
    wrapper.unmount();
  });

  it("validates host and port before invoking the sidecar", async () => {
    const api = installHostApi();
    const wrapper = mountHome();
    await flushPromises();
    await wrapper.find("form").trigger("submit");
    expect(wrapper.find(".home-alert").text()).toBe(t("home.quickConnect.hostRequired"));
    expect(api.invoke).not.toHaveBeenCalled();

    await wrapper.find("#home-quick-host").setValue("example.com");
    const portInput = wrapper.findAll("input").find((input) => input.element.getAttribute("placeholder") === "22");
    await portInput!.setValue("70000");
    await wrapper.find("form").trigger("submit");
    expect(wrapper.find(".home-alert").text()).toBe(t("home.quickConnect.portInvalid"));
    expect(api.invoke).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("connects an ad-hoc SSH session through connection/connect and openWorkbench", async () => {
    const api = installHostApi();
    const wrapper = mountHome();
    await flushPromises();
    await wrapper.find("#home-quick-host").setValue("prod.example.com");
    await wrapper.find("#home-quick-host").trigger("blur");
    const inputs = wrapper.findAll("input");
    const portInput = inputs.find((input) => input.element.getAttribute("placeholder") === "22");
    expect(portInput).toBeTruthy();
    await portInput!.setValue("2222");
    const userInput = inputs.find((input) => input.element.getAttribute("autocomplete") === "username");
    await userInput!.setValue("deploy");
    await wrapper.find('input[type="password"]').setValue("hunter2");

    await wrapper.find("form").trigger("submit");
    await flushPromises();

    expect(api.invoke).toHaveBeenCalledTimes(1);
    const [method, params] = api.invoke.mock.calls[0];
    expect(method).toBe("connection/connect");
    const connection = (params as { connection: Record<string, unknown> }).connection;
    expect(connection).toMatchObject({
      name: "deploy@prod.example.com",
      host: "prod.example.com",
      port: 2222,
      username: "deploy",
      password: "hunter2",
      external_config: { protocol: "ssh", authentication: "password" },
    });
    expect(typeof connection.id).toBe("string");
    expect(String(connection.id)).toContain("remotex-quick-");

    expect(api.openWorkbench).toHaveBeenCalledTimes(1);
    const [contributionId, context, options] = api.openWorkbench.mock.calls[0];
    expect(contributionId).toBe(WORKBENCH_ID);
    expect(options).toEqual({ forceNew: true });
    expect(context.plugin).toMatchObject({
      mode: "quick-connect",
      connectionId: connection.id,
      connection: { host: "prod.example.com", port: 2222, protocol: "ssh" },
    });
    expect((wrapper.find('input[type="password"]').element as HTMLInputElement).value).toBe("");
    wrapper.unmount();
  });

  it("switches protocol defaults when picking RDP and omits the username for VNC", async () => {
    installHostApi();
    const wrapper = mountHome();
    await flushPromises();
    const protoButtons = wrapper.findAll(".home-proto");
    await protoButtons[1].trigger("click");
    const inputs = wrapper.findAll("input");
    expect((inputs.find((input) => input.element.getAttribute("placeholder") === "3389")!.element as HTMLInputElement).value).toBe("3389");
    expect(wrapper.find('input[autocomplete="username"]').exists()).toBe(true);

    await protoButtons[2].trigger("click");
    expect((inputs.find((input) => input.element.getAttribute("placeholder") === "5900")!.element as HTMLInputElement).value).toBe("5900");
    expect(wrapper.find('input[autocomplete="username"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows a clear timeout/error message when connection/connect fails", async () => {
    const api = installHostApi({
      invoke: vi.fn(async () => {
        throw new Error("timed out waiting for connection");
      }),
    });
    const wrapper = mountHome();
    await flushPromises();
    await wrapper.find("#home-quick-host").setValue("slow.example.com");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(api.openWorkbench).not.toHaveBeenCalled();
    expect(wrapper.find(".home-alert").text()).toContain("timed out waiting for connection");
    wrapper.unmount();
  });

  it("lists saved connections, remembers the clicked one first, and handles load failure", async () => {
    installHostApi();
    const openConnection = vi.fn();
    const wrapper = mountHome({ openConnection });
    await flushPromises();
    const rows = wrapper.findAll(".home-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("Saved SSH");
    expect(rows[0].text()).toContain("Connected");
    expect(rows[1].text()).toContain("Read-only");

    await rows[1].trigger("click");
    expect(openConnection).toHaveBeenCalledWith(expect.objectContaining({ id: "saved-rdp", name: "Saved RDP" }));
    expect(pluginStore.getItem(HOME_RECENT_KEY)).toBe(JSON.stringify(["saved-rdp"]));

    await nextTick();
    expect(wrapper.findAll(".home-row")[0].text()).toContain("Saved RDP");
    expect(wrapper.findAll(".home-row")[0].text()).toContain("Recent");
    wrapper.unmount();

    installHostApi({ request: vi.fn(async () => { throw new Error("offline"); }) });
    const failing = mountHome();
    await flushPromises();
    expect(failing.find(".home-recent-state").text()).toContain(t("home.recent.loadFailed"));
    await failing.find(".home-retry").trigger("click");
    await flushPromises();
    failing.unmount();
  });

  it("shows an empty state when the host has no saved connections", async () => {
    installHostApi({ request: vi.fn(async () => ({ connections: [] })) });
    const wrapper = mountHome();
    await flushPromises();
    expect(wrapper.find(".home-recent-state.empty").text()).toContain(t("home.recent.empty"));
    wrapper.unmount();
  });
});
