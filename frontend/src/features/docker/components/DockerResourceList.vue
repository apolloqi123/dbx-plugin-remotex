<script setup lang="ts">
// 只读资源表格（镜像 / 卷 / 网络）：表头 + 对齐列，窄面板按容器查询收起次要列。
import {
  dockerImageDisplayName,
  shortDockerId,
  type DockerImage,
  type DockerNetwork,
  type DockerVolume,
} from "../lib/dockerPanelModel";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  view: "images" | "volumes" | "networks";
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
}>();

const shortId = shortDockerId;

function imageName(image: DockerImage): string {
  return dockerImageDisplayName(image, props.t("docker.imageDangling"));
}
</script>

<template>
  <div
    v-if="props.view === 'images'"
    class="docker-resource-table is-images"
    role="table"
    :aria-label="props.t('docker.tabImages')"
  >
    <div class="docker-resource-head" role="row">
      <span class="docker-resource-cell col-name" role="columnheader">{{ props.t("docker.colRepositoryTag") }}</span>
      <span class="docker-resource-cell col-id" role="columnheader">{{ props.t("docker.colImageId") }}</span>
      <span class="docker-resource-cell col-size" role="columnheader">{{ props.t("docker.colSize") }}</span>
      <span class="docker-resource-cell col-created" role="columnheader">{{ props.t("docker.colCreated") }}</span>
    </div>
    <ul class="docker-resource-rows" role="rowgroup">
      <li
        v-for="image in props.images"
        :key="`${image.id}|${image.repository}|${image.tag}`"
        class="docker-resource-row"
        role="row"
      >
        <span class="docker-resource-cell col-name docker-resource-primary" role="cell" :title="imageName(image)">
          {{ imageName(image) }}
        </span>
        <span class="docker-resource-cell col-id docker-resource-code" role="cell" :title="image.id">
          {{ shortId(image.id) }}
        </span>
        <span class="docker-resource-cell col-size docker-resource-value" role="cell" :title="image.size">
          {{ image.size || "—" }}
        </span>
        <span class="docker-resource-cell col-created docker-resource-muted" role="cell" :title="image.createdAt">
          {{ image.createdAt || "—" }}
        </span>
      </li>
    </ul>
  </div>

  <div
    v-else-if="props.view === 'volumes'"
    class="docker-resource-table is-volumes"
    role="table"
    :aria-label="props.t('docker.tabVolumes')"
  >
    <div class="docker-resource-head" role="row">
      <span class="docker-resource-cell col-name" role="columnheader">{{ props.t("docker.colName") }}</span>
      <span class="docker-resource-cell col-driver" role="columnheader">{{ props.t("docker.colDriver") }}</span>
      <span class="docker-resource-cell col-mountpoint" role="columnheader">{{ props.t("docker.colMountpoint") }}</span>
      <span class="docker-resource-cell col-scope" role="columnheader">{{ props.t("docker.colScope") }}</span>
    </div>
    <ul class="docker-resource-rows" role="rowgroup">
      <li v-for="volume in props.volumes" :key="volume.name" class="docker-resource-row" role="row">
        <span class="docker-resource-cell col-name docker-resource-primary" role="cell" :title="volume.name">
          {{ volume.name }}
        </span>
        <span class="docker-resource-cell col-driver docker-resource-value" role="cell" :title="volume.driver">
          {{ volume.driver || "—" }}
        </span>
        <span class="docker-resource-cell col-mountpoint docker-resource-code" role="cell" :title="volume.mountpoint">
          {{ volume.mountpoint || "—" }}
        </span>
        <span class="docker-resource-cell col-scope docker-resource-muted" role="cell" :title="volume.scope">
          {{ volume.scope || "—" }}
        </span>
      </li>
    </ul>
  </div>

  <div
    v-else
    class="docker-resource-table is-networks"
    role="table"
    :aria-label="props.t('docker.tabNetworks')"
  >
    <div class="docker-resource-head" role="row">
      <span class="docker-resource-cell col-name" role="columnheader">{{ props.t("docker.colName") }}</span>
      <span class="docker-resource-cell col-id" role="columnheader">{{ props.t("docker.colNetworkId") }}</span>
      <span class="docker-resource-cell col-driver" role="columnheader">{{ props.t("docker.colDriver") }}</span>
      <span class="docker-resource-cell col-scope" role="columnheader">{{ props.t("docker.colScope") }}</span>
    </div>
    <ul class="docker-resource-rows" role="rowgroup">
      <li v-for="network in props.networks" :key="network.id" class="docker-resource-row" role="row">
        <span class="docker-resource-cell col-name docker-resource-primary" role="cell" :title="network.id">
          {{ network.name || shortId(network.id) }}
        </span>
        <span class="docker-resource-cell col-id docker-resource-code" role="cell" :title="network.id">
          {{ shortId(network.id) }}
        </span>
        <span class="docker-resource-cell col-driver docker-resource-value" role="cell" :title="network.driver">
          {{ network.driver || "—" }}
        </span>
        <span class="docker-resource-cell col-scope docker-resource-muted" role="cell" :title="network.scope">
          {{ network.scope || "—" }}
        </span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.docker-resource-table {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
}

.docker-resource-head,
.docker-resource-row {
  display: grid;
  align-items: center;
  column-gap: 14px;
  padding: 0 10px;
}

.docker-resource-head {
  position: sticky;
  top: 0;
  z-index: 1;
  flex: 0 0 auto;
  min-height: 30px;
  background: var(--background);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
  color: var(--muted-foreground);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.015em;
}

.docker-resource-rows {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.docker-resource-row {
  min-height: 34px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  transition: background 100ms ease;
}

.docker-resource-row:hover {
  background: color-mix(in srgb, var(--foreground) 4%, transparent);
}

.docker-resource-cell {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.docker-resource-primary {
  color: var(--foreground);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: -0.005em;
}

.docker-resource-code {
  color: color-mix(in srgb, var(--foreground) 76%, transparent);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
}

.docker-resource-value {
  color: color-mix(in srgb, var(--foreground) 84%, transparent);
  font-size: 11.5px;
}

.docker-resource-muted {
  color: var(--muted-foreground);
  font-size: 11px;
}

.is-images .docker-resource-head,
.is-images .docker-resource-row {
  grid-template-columns: minmax(0, 2.2fr) minmax(0, 1.05fr) minmax(0, 0.65fr) minmax(0, 1.45fr);
}

.is-volumes .docker-resource-head,
.is-volumes .docker-resource-row {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.55fr) minmax(0, 2.5fr) minmax(0, 0.55fr);
}

.is-networks .docker-resource-head,
.is-networks .docker-resource-row {
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1.05fr) minmax(0, 0.7fr) minmax(0, 0.65fr);
}

@container (max-width: 620px) {
  .is-images .docker-resource-head,
  .is-images .docker-resource-row {
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 0.7fr);
  }
  .is-images .col-created {
    display: none;
  }
  .is-volumes .docker-resource-head,
  .is-volumes .docker-resource-row {
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.55fr) minmax(0, 2fr);
  }
  .is-volumes .col-scope {
    display: none;
  }
  .is-networks .docker-resource-head,
  .is-networks .docker-resource-row {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 0.7fr);
  }
  .is-networks .col-scope {
    display: none;
  }
}

@container (max-width: 440px) {
  .is-images .docker-resource-head,
  .is-images .docker-resource-row {
    grid-template-columns: minmax(0, 2fr) minmax(0, 0.7fr);
  }
  .is-images .col-id {
    display: none;
  }
  .is-volumes .docker-resource-head,
  .is-volumes .docker-resource-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.8fr);
  }
  .is-volumes .col-driver {
    display: none;
  }
  .is-networks .docker-resource-head,
  .is-networks .docker-resource-row {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 0.7fr);
  }
  .is-networks .col-id {
    display: none;
  }
}
</style>
