/**
 * Docker 面板列表夹具（docker/list 的容器/镜像/卷/网络数据）：与 sidecar
 * 载荷形状一一对应；单独成文件避免 mock/host/docker.ts 超出源文件行数上限。
 */
export const DOCKER_OFF_LIST = {
  available: false,
  needsSudo: false,
  containers: [],
  images: [],
  volumes: [],
  networks: [],
};

export const DOCKER_SUDO_LIST = {
  available: false,
  needsSudo: true,
  containers: [],
  images: [],
  volumes: [],
  networks: [],
};

export const DOCKER_DEFAULT_LIST = {
  available: true,
  needsSudo: false,
  containers: [
    { id: "d4a7c9f1e2b3a1c0d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7", name: "web-nginx", image: "nginx:1.27", state: "running", status: "Up 3 days", ports: "0.0.0.0:8080->80/tcp, :::8080->80/tcp", createdAt: "2026-09-25 08:15:04 +0000 UTC", command: "nginx -g 'daemon off;'" },
    { id: "9f8e7d6c5b4a", name: "cache-redis", image: "redis:7-alpine", state: "running", status: "Up 26 hours", ports: "127.0.0.1:6379->6379/tcp", createdAt: "2026-09-27 09:30:00 +0000 UTC", command: "redis-server --appendonly yes" },
    { id: "1a2b3c4d5e6f", name: "db-postgres", image: "postgres:16", state: "exited", status: "Exited (0) 2 hours ago", ports: "", createdAt: "2026-09-18 21:30:00 +0000 UTC", command: "postgres" },
    { id: "0f1e2d3c4b5a", name: "worker-queue", image: "python:3.12-slim", state: "paused", status: "Up 5 days (Paused)", ports: "", createdAt: "2026-09-23 12:00:00 +0000 UTC", command: "python -m worker" },
    { id: "a1b2c3d4e5f6", name: "nacos", image: "nacos/nacos-server:v2.3.2", state: "running", status: "Up 2 days", ports: "0.0.0.0:8848->8848/tcp", createdAt: "2026-09-26 10:00:00 +0000 UTC", command: "bin/docker-startup.sh" },
    { id: "b2c3d4e5f6a7", name: "gateway-nginx", image: "nginx:1.27", state: "running", status: "Up 2 days", ports: "0.0.0.0:80->80/tcp", createdAt: "2026-09-26 11:00:00 +0000 UTC", command: "sh -c 'NACOS_ADDR=nacos:8848 nginx -g \"daemon off;\"'" },
  ],
  images: [
    { id: "sha256:1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809", repository: "nginx", tag: "1.27", size: "187MB", createdAt: "2026-09-20 08:00:00 +0000 UTC" },
    { id: "sha256:2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a", repository: "redis", tag: "7-alpine", size: "41.2MB", createdAt: "2026-09-21 09:10:00 +0000 UTC" },
    { id: "sha256:3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b", repository: "postgres", tag: "16", size: "432MB", createdAt: "2026-09-18 12:00:00 +0000 UTC" },
    { id: "sha256:4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c", repository: "<none>", tag: "<none>", size: "12.5MB", createdAt: "2026-09-22 14:20:00 +0000 UTC" },
  ],
  volumes: [
    { name: "pgdata", driver: "local", mountpoint: "/var/lib/docker/volumes/pgdata/_data", scope: "local" },
    { name: "redis-data", driver: "local", mountpoint: "/var/lib/docker/volumes/redis-data/_data", scope: "local" },
    { name: "nginx-certbot", driver: "local", mountpoint: "/var/lib/docker/volumes/nginx-certbot/_data", scope: "local" },
    { name: "app-uploads", driver: "local", mountpoint: "/var/lib/docker/volumes/app-uploads/_data", scope: "local" },
  ],
  networks: [
    { id: "f1e2d3c4b5a6", name: "bridge", driver: "bridge", scope: "local" },
    { id: "a2b3c4d5e6f7", name: "host", driver: "host", scope: "local" },
    { id: "b3c4d5e6f7a8", name: "none", driver: "null", scope: "local" },
    { id: "c4d5e6f7a8b9", name: "app_default", driver: "bridge", scope: "local" },
  ],
};
