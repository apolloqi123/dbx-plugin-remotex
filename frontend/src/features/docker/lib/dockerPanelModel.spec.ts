import { describe, expect, it } from "vitest";
import {
  containerMatchesQuery,
  dockerImageDisplayName,
  dockerListPayload,
  dockerListSignature,
  dockerResourcesPayload,
  searchContainers,
  searchImages,
  searchNetworks,
  searchVolumes,
  type DockerContainer,
} from "./dockerPanelModel";

function container(patch: Partial<DockerContainer> = {}): DockerContainer {
  return {
    id: "d4a7c9f1e2b3a1c0d4e5f6",
    name: "web-nginx",
    image: "nginx:1.27",
    state: "running",
    status: "Up 3 days",
    ports: "0.0.0.0:8080->80/tcp",
    createdAt: "2026-09-25 08:15:04 +0000 UTC",
    command: "nginx -g 'daemon off;'",
    ...patch,
  };
}

describe("containerMatchesQuery", () => {
  it("matches name, image, id, state, status and ports case-insensitively", () => {
    const row = container();
    expect(containerMatchesQuery(row, "WEB")).toBe(true);
    expect(containerMatchesQuery(row, "redis")).toBe(false);
    expect(containerMatchesQuery(row, "nginx:1.27")).toBe(true);
    expect(containerMatchesQuery(row, "d4a7c9")).toBe(true);
    expect(containerMatchesQuery(row, "RUNNING")).toBe(true);
    expect(containerMatchesQuery(row, "8080")).toBe(true);
  });

  it("supports subsequence fuzz on identity fields", () => {
    const row = container();
    expect(containerMatchesQuery(row, "wng")).toBe(true);
    expect(containerMatchesQuery(row, "wz")).toBe(false);
    expect(containerMatchesQuery(container({ name: "trans-hub_ymt_psbc.1.1te84" }), "ymtpsbc")).toBe(true);
    // 端口/状态只做子串，避免子序列误命中。
    expect(containerMatchesQuery(container({ ports: "0.0.0.0:8080->80/tcp" }), "8080")).toBe(true);
    expect(containerMatchesQuery(container({ ports: "0.0.0.0:8080->80/tcp" }), "8088")).toBe(false);
  });

  it("requires every whitespace-separated term (AND)", () => {
    const row = container();
    expect(containerMatchesQuery(row, "web 8080")).toBe(true);
    expect(containerMatchesQuery(row, "web 6379")).toBe(false);
    expect(containerMatchesQuery(row, "   ")).toBe(true);
  });
});

describe("searchContainers", () => {
  const rows = [
    container(),
    container({ id: "9f8e7d6c5b4a", name: "cache-redis", image: "redis:7-alpine", ports: "127.0.0.1:6379->6379/tcp" }),
    container({ id: "1a2b3c4d5e6f", name: "db-postgres", image: "postgres:16", state: "exited", status: "Exited (0) 2 hours ago", ports: "" }),
  ];

  it("filters rows and keeps order for equal scores", () => {
    expect(searchContainers(rows, "redis").map((row) => row.name)).toEqual(["cache-redis"]);
    expect(searchContainers(rows, "e").map((row) => row.name)).toEqual(["web-nginx", "cache-redis", "db-postgres"]);
  });

  it("matches container commands too", () => {
    const row = container({ command: "sh -c 'NACOS_ADDR=nacos:8848 nginx'" });
    expect(containerMatchesQuery(row, "nacos")).toBe(true);
    expect(containerMatchesQuery(container({ command: "" }), "nacos")).toBe(false);
  });

  it("ranks exact and leading name matches above image/command substring matches", () => {
    const nacosCommand = container({
      id: "111111111111",
      name: "gateway-nginx",
      image: "nginx:1.27",
      command: "sh -c 'NACOS_ADDR=nacos:8848 nginx -g \"daemon off;\"'",
    });
    const nacosImage = container({
      id: "222222222222",
      name: "registry",
      image: "nacos/nacos-server:v2.3.2",
      command: "",
    });
    const nacosNamed = container({ id: "333333333333", name: "nacos", image: "nacos/nacos-server:v2.3.2", command: "" });
    const prefixNamed = container({ id: "444444444444", name: "nacos-cluster", image: "nginx:1.27", command: "" });

    expect(searchContainers([nacosCommand, nacosImage, prefixNamed, nacosNamed], "nacos").map((row) => row.name)).toEqual([
      "nacos",
      "nacos-cluster",
      "registry",
      "gateway-nginx",
    ]);
  });

  it("ranks name substring matches above command-only matches", () => {
    const commandOnly = container({ id: "aaaa11112222", name: "worker", image: "python:3.12", command: "run --target=payments" });
    const nameMatch = container({ id: "bbbb33334444", name: "payments-api", image: "node:22", command: "node server.js" });
    expect(searchContainers([commandOnly, nameMatch], "payments").map((row) => row.name)).toEqual([
      "payments-api",
      "worker",
    ]);
  });

  it("keeps name substring matches above exact image or id matches", () => {
    const exactImage = container({ id: "aaaa11112222", name: "other", image: "nacos", command: "" });
    const exactId = container({ id: "nacos", name: "third", image: "alpine", command: "" });
    const nameSubstring = container({ id: "cccc33334444", name: "mynacos", image: "alpine", command: "" });
    expect(searchContainers([exactImage, exactId, nameSubstring], "nacos").map((row) => row.name)).toEqual([
      "mynacos",
      "other",
      "third",
    ]);
  });

  it("does not let a fuzzy name subsequence outrank an exact image match", () => {
    const fuzzyName = container({ id: "aaaa11112222", name: "redundant-ids", image: "alpine", command: "" });
    const exactImage = container({ id: "bbbb33334444", name: "other", image: "redis", command: "" });
    expect(searchContainers([fuzzyName, exactImage], "redis").map((row) => row.name)).toEqual([
      "other",
      "redundant-ids",
    ]);
  });

  it("returns the same list for an empty query", () => {
    expect(searchContainers(rows, "   ")).toBe(rows);
  });

  it("returns nothing when no row matches", () => {
    expect(searchContainers(rows, "no-such-container")).toEqual([]);
  });
});

describe("resource lists and search", () => {
  const images = [
    { id: "sha256:aaa", repository: "nginx", tag: "1.27", size: "187MB", createdAt: "2026-09-20" },
    { id: "sha256:bbb", repository: "nacos/nacos-server", tag: "v2.3.2", size: "600MB", createdAt: "2026-09-21" },
    { id: "sha256:ccc", repository: "<none>", tag: "<none>", size: "12MB", createdAt: "2026-09-22" },
  ];
  const volumes = [
    { name: "pgdata", driver: "local", mountpoint: "/var/lib/docker/volumes/pgdata/_data", scope: "local" },
    { name: "nacos-data", driver: "local", mountpoint: "/var/lib/docker/volumes/nacos-data/_data", scope: "local" },
  ];
  const networks = [
    { id: "111111111111", name: "bridge", driver: "bridge", scope: "local" },
    { id: "222222222222", name: "nacos-net", driver: "bridge", scope: "local" },
  ];

  it("normalizes resource arrays from docker/list", () => {
    const payload = dockerListPayload({
      available: true,
      containers: [{ id: "c1", name: "web", command: "nginx" }],
      images: [{ id: "sha256:aaa", repository: "nginx", tag: "1.27", size: "187MB", createdAt: "now" }],
      volumes: [{ name: "pgdata", driver: "local", mountpoint: "/mnt", scope: "local" }],
      networks: [{ id: "n1", name: "bridge", driver: "bridge", scope: "local" }],
    });
    expect(payload.containers[0].command).toBe("nginx");
    expect(payload.images).toHaveLength(1);
    expect(payload.volumes[0].mountpoint).toBe("/mnt");
    expect(payload.networks[0].name).toBe("bridge");
    // Older sidecars omit the resource arrays; they normalize to empty lists.
    const legacy = dockerListPayload({ available: true, containers: [] });
    expect(legacy.images).toEqual([]);
    expect(legacy.volumes).toEqual([]);
    expect(legacy.networks).toEqual([]);
    const lazyResources = dockerResourcesPayload({
      images: [{ id: "sha256:ccc", repository: "redis", tag: "7", size: "41MB", createdAt: "now" }],
      volumes: [],
      networks: [{ id: "n1", name: "bridge", driver: "bridge", scope: "local" }],
    });
    expect(lazyResources.images[0].repository).toBe("redis");
    expect(lazyResources.volumes).toEqual([]);
    expect(lazyResources.networks[0].name).toBe("bridge");
  });

  it("formats dangling images and short ids", () => {
    expect(dockerImageDisplayName(images[0], "dangling")).toBe("nginx:1.27");
    expect(dockerImageDisplayName(images[2], "dangling")).toBe("dangling");
    expect(dockerImageDisplayName({ repository: "", tag: "latest" }, "dangling")).toBe("latest");
  });

  it("ranks exact resource names above partial matches", () => {
    expect(searchImages(images, "nginx").map((image) => image.repository)).toEqual(["nginx"]);
    expect(searchImages(images, "nacos").map((image) => image.repository)).toEqual(["nacos/nacos-server"]);
    const volumesWithExact = [
      ...volumes,
      { name: "nacos", driver: "local", mountpoint: "/var/lib/docker/volumes/nacos/_data", scope: "local" },
    ];
    expect(searchVolumes(volumesWithExact, "nacos").map((volume) => volume.name)).toEqual(["nacos", "nacos-data"]);
    const networksWithExact = [...networks, { id: "333333333333", name: "nacos", driver: "bridge", scope: "local" }];
    expect(searchNetworks(networksWithExact, "nacos").map((network) => network.name)).toEqual(["nacos", "nacos-net"]);
    expect(searchVolumes(volumes, "   ")).toBe(volumes);
  });
});

describe("dockerListSignature", () => {
  const rows = [container()];

  it("is stable for identical payloads and changes with identity fields", () => {
    const base = dockerListSignature(true, false, rows);
    expect(dockerListSignature(true, false, rows.map((row) => ({ ...row })))).toBe(base);
    expect(dockerListSignature(true, false, [container({ status: "Up 4 days" })])).not.toBe(base);
    expect(dockerListSignature(true, false, [container({ command: "changed" })])).not.toBe(base);
    expect(dockerListSignature(false, true, rows)).not.toBe(base);
  });

  it("changes when resource lists change", () => {
    const images = [{ id: "sha256:aaa", repository: "nginx", tag: "1.27", size: "187MB", createdAt: "now" }];
    const base = dockerListSignature(true, false, rows, images, [], []);
    expect(dockerListSignature(true, false, rows, images.map((image) => ({ ...image })), [], [])).toBe(base);
    expect(
      dockerListSignature(true, false, rows, [...images, { ...images[0], id: "sha256:bbb" }], [], []),
    ).not.toBe(base);
    expect(
      dockerListSignature(true, false, rows, images, [{ name: "pgdata", driver: "local", mountpoint: "/mnt", scope: "local" }], []),
    ).not.toBe(base);
    expect(
      dockerListSignature(true, false, rows, images, [], [{ id: "n1", name: "bridge", driver: "bridge", scope: "local" }]),
    ).not.toBe(base);
  });
});
