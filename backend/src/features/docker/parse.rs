//! Docker feature layer.

use super::*;

// —— Parsing (pure, fixture-tested) ———————————————————————

/// One row of `docker ps -a --format` (tab-separated, NyaTerm field set).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerRow {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
    pub created_at: String,
    pub command: String,
}

/// One row of `docker images -a --format`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRow {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created_at: String,
}

/// One row of `docker volume ls --format`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRow {
    pub name: String,
    pub driver: String,
    pub mountpoint: String,
    pub scope: String,
}

/// One row of `docker network ls --format`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRow {
    pub id: String,
    pub name: String,
    pub driver: String,
    pub scope: String,
}

/// Extracts the text between two exact marker lines (end marker optional —
/// everything after the start marker is returned). Exact whole-line
/// equality on both ends; the sentinel names are unusual enough that a
/// container log echoing them stays a documented corner case.
pub(crate) fn marker_section<'a>(output: &'a str, start: &str, end: Option<&str>) -> &'a str {
    let mut cursor = 0usize;
    let mut begin: Option<usize> = None;
    for line in output.split_inclusive('\n') {
        let trimmed = line.trim();
        if let Some(start_at) = begin {
            if Some(trimmed) == end {
                return &output[start_at..cursor];
            }
        } else if trimmed == start {
            begin = Some(cursor + line.len());
        }
        cursor += line.len();
    }
    match begin {
        Some(start_at) => &output[start_at..],
        None => "",
    }
}

/// Probe verdict for one host: docker CLI present, daemon reachable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Probe {
    pub docker_found: bool,
    pub daemon_ok: bool,
}

/// Parses the `DBXDOCKER_PROBE` section (two self-describing lines).
pub fn parse_probe(output: &str) -> Probe {
    let mut probe = Probe::default();
    for line in marker_section(output, "DBXDOCKER_PROBE", Some("DBXDOCKER_PS")).lines() {
        match line.trim() {
            "docker-found" => probe.docker_found = true,
            "daemon-ok" => probe.daemon_ok = true,
            _ => {}
        }
    }
    probe
}

/// Decodes the JSON-escaped Command column emitted by `{{json .Command}}`.
/// Unquoted input (legacy fixtures / CLIs without the column) passes through.
fn decode_command(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with('"') && trimmed.ends_with('"') {
        if let Ok(value) = serde_json::from_str::<String>(trimmed) {
            return value;
        }
    }
    trimmed.to_string()
}

/// True when output contains at least one well-formed `docker ps` row. Used
/// instead of a bare emptiness check so stderr appended by the local runner
/// cannot suppress the legacy-format retry.
pub fn has_ps_rows(section: &str) -> bool {
    section
        .lines()
        .any(|line| line.split('\t').count() >= 7 && !line.starts_with('\t'))
}

/// Parses the tab-separated `docker ps` section. Malformed rows (wrong
/// column count, empty ids) are skipped line by line — one bad row must
/// never hide the rest of the list.
pub fn parse_ps_section(section: &str) -> Vec<ContainerRow> {
    let mut rows = Vec::new();
    for line in section.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 7 || fields[0].trim().is_empty() {
            continue;
        }
        rows.push(ContainerRow {
            id: fields[0].trim().to_string(),
            name: fields[1].trim().to_string(),
            image: fields[2].trim().to_string(),
            state: fields[3].trim().to_string(),
            status: fields[4].trim().to_string(),
            ports: fields[5].trim().to_string(),
            created_at: fields[6].trim().to_string(),
            command: fields
                .get(7)
                .map(|value| decode_command(value))
                .unwrap_or_default(),
        });
    }
    rows
}

/// Derives the machine state from the human Status text of a pre-1.13
/// `docker ps` row (no `.State` column): "Up 3 hours" → running,
/// "Exited (0) 2 days ago" → exited, and so on. Unrecognized text degrades
/// to "unknown" — the panel's state badge, not control flow, consumes it.
pub(crate) fn legacy_state_from_status(status: &str) -> String {
    let status = status.trim();
    let lowered = status.to_ascii_lowercase();
    if lowered.starts_with("up") {
        // Paused containers render "Up 2 hours (Paused)".
        if lowered.contains("(paused)") {
            return "paused".to_string();
        }
        return "running".to_string();
    }
    if lowered.starts_with("exited") {
        return "exited".to_string();
    }
    if lowered.starts_with("created") {
        return "created".to_string();
    }
    if lowered.starts_with("restarting") {
        return "restarting".to_string();
    }
    if lowered.starts_with("dead") {
        return "dead".to_string();
    }
    if lowered.starts_with("removing") {
        return "removing".to_string();
    }
    "unknown".to_string()
}

/// Parses the pre-1.13 fallback section (6 tab-separated columns — no
/// State). Same malformed-row tolerance as [`parse_ps_section`].
pub fn parse_ps_section_legacy(section: &str) -> Vec<ContainerRow> {
    let mut rows = Vec::new();
    for line in section.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 6 || fields[0].trim().is_empty() {
            continue;
        }
        let status = fields[3].trim().to_string();
        rows.push(ContainerRow {
            id: fields[0].trim().to_string(),
            name: fields[1].trim().to_string(),
            image: fields[2].trim().to_string(),
            state: legacy_state_from_status(&status),
            status,
            ports: fields[4].trim().to_string(),
            created_at: fields[5].trim().to_string(),
            command: fields
                .get(6)
                .map(|value| value.trim().to_string())
                .unwrap_or_default(),
        });
    }
    rows
}

fn field_or_empty(fields: &[&str], index: usize) -> String {
    fields
        .get(index)
        .map(|value| value.trim().to_string())
        .unwrap_or_default()
}

/// Parses tab-separated `images` rows (`ID / Repository / Tag / Size / CreatedAt`).
/// Only ID/repository/tag are required; trailing fields default to empty.
pub fn parse_images_section(section: &str) -> Vec<ImageRow> {
    let mut rows = Vec::new();
    for line in section.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 3 || fields[0].trim().is_empty() {
            continue;
        }
        rows.push(ImageRow {
            id: field_or_empty(&fields, 0),
            repository: field_or_empty(&fields, 1),
            tag: field_or_empty(&fields, 2),
            size: field_or_empty(&fields, 3),
            created_at: field_or_empty(&fields, 4),
        });
    }
    rows
}

/// Parses tab-separated `volume ls` rows (`Name / Driver / Mountpoint / Scope`).
/// Name/driver are required; mountpoint/scope default to empty.
pub fn parse_volumes_section(section: &str) -> Vec<VolumeRow> {
    let mut rows = Vec::new();
    for line in section.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 2 || fields[0].trim().is_empty() {
            continue;
        }
        rows.push(VolumeRow {
            name: field_or_empty(&fields, 0),
            driver: field_or_empty(&fields, 1),
            mountpoint: field_or_empty(&fields, 2),
            scope: field_or_empty(&fields, 3),
        });
    }
    rows
}

/// Parses tab-separated `network ls` rows (`ID / Name / Driver / Scope`).
/// ID/name are required; driver/scope default to empty.
pub fn parse_networks_section(section: &str) -> Vec<NetworkRow> {
    let mut rows = Vec::new();
    for line in section.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 2 || fields[0].trim().is_empty() {
            continue;
        }
        rows.push(NetworkRow {
            id: field_or_empty(&fields, 0),
            name: field_or_empty(&fields, 1),
            driver: field_or_empty(&fields, 2),
            scope: field_or_empty(&fields, 3),
        });
    }
    rows
}

/// Test-only marker assembly helper for the combined parser fixtures.
#[cfg(test)]
pub fn list_output_with_resources(
    ps_section: &str,
    images: &str,
    volumes: &str,
    networks: &str,
) -> String {
    format!(
        "DBXDOCKER_PROBE\ndocker-found\ndaemon-ok\nDBXDOCKER_PS\n{ps_section}\n\
         {IMAGES_MARKER}\n{images}\n\
         {VOLUMES_MARKER}\n{volumes}\n\
         {NETWORKS_MARKER}\n{networks}"
    )
}

/// Parses a standalone `docker/resources` collector output into
/// `{images, volumes, networks}`.
pub fn resources_payload(output: &str) -> Value {
    let images = parse_images_section(marker_section(output, IMAGES_MARKER, Some(VOLUMES_MARKER)));
    let volumes = parse_volumes_section(marker_section(
        output,
        VOLUMES_MARKER,
        Some(NETWORKS_MARKER),
    ));
    let networks = parse_networks_section(marker_section(output, NETWORKS_MARKER, None));
    json!({
        "images": images,
        "volumes": volumes,
        "networks": networks,
    })
}

/// True when all three resource lists in a payload are empty.
pub fn resources_payload_empty(payload: &Value) -> bool {
    ["images", "volumes", "networks"].iter().all(|key| {
        payload[*key]
            .as_array()
            .map(|rows| rows.is_empty())
            .unwrap_or(true)
    })
}

/// Assembles the `docker/list` payload from raw script output:
/// `{available, needsSudo, containers}`. `needsSudo` is the found-but-
/// denied combination (docker CLI present, daemon socket refused) — the
/// actions still have a path via the Quick Sudo fallback. A
/// [`PS_LEGACY_MARKER`] inside the ps section splits off the pre-1.13
/// fallback rows (6 columns, state derived from Status text).
pub fn list_payload(output: &str) -> Value {
    let probe = parse_probe(output);
    let available = probe.docker_found && probe.daemon_ok;
    let needs_sudo = probe.docker_found && !probe.daemon_ok;
    let section = marker_section(output, "DBXDOCKER_PS", Some(IMAGES_MARKER));
    let (modern, legacy) = match section.find(PS_LEGACY_MARKER) {
        Some(index) => (
            &section[..index],
            Some(&section[index + PS_LEGACY_MARKER.len()..]),
        ),
        None => (section, None),
    };
    let mut containers = parse_ps_section(modern);
    if let Some(legacy_section) = legacy {
        containers.extend(parse_ps_section_legacy(legacy_section));
    }
    let images = parse_images_section(marker_section(output, IMAGES_MARKER, Some(VOLUMES_MARKER)));
    let volumes = parse_volumes_section(marker_section(
        output,
        VOLUMES_MARKER,
        Some(NETWORKS_MARKER),
    ));
    let networks = parse_networks_section(marker_section(output, NETWORKS_MARKER, None));
    json!({
        "available": available,
        "needsSudo": needs_sudo,
        "containers": containers,
        "images": images,
        "volumes": volumes,
        "networks": networks,
    })
}

/// Key fields projected out of one `docker inspect` JSON document.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InspectSummary {
    pub id: String,
    pub name: String,
    pub image: String,
    pub status: String,
    pub running: bool,
    pub started_at: String,
    pub health: Option<String>,
    pub restart_policy: String,
}

/// Parses `docker inspect` output (a JSON array; the first element wins)
/// into the summary. Missing/absent fields degrade to defaults so a
/// truncated or exotic inspect document never fails the logs view.
pub fn parse_inspect_output(text: &str) -> Option<InspectSummary> {
    let parsed: Value = serde_json::from_str(text.trim()).ok()?;
    let container = parsed.as_array()?.first()?;
    let state = container.get("State");
    let string_at = |pointer: &str| -> String {
        container
            .pointer(pointer)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    Some(InspectSummary {
        id: string_at("/Id"),
        name: string_at("/Name").trim_start_matches('/').to_string(),
        image: string_at("/Config/Image"),
        status: state
            .and_then(|state| state.get("Status"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        running: state
            .and_then(|state| state.get("Running"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        started_at: state
            .and_then(|state| state.get("StartedAt"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        health: state
            .and_then(|state| state.get("Health"))
            .and_then(|health| health.get("Status"))
            .and_then(Value::as_str)
            .map(str::to_string),
        restart_policy: container
            .pointer("/HostConfig/RestartPolicy/Name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
    })
}

/// Assembles the `docker/logs` payload: `{logs, container}` where
/// `container` is the optional inspect summary (null when inspect failed,
/// e.g. the container vanished between list and logs).
pub fn logs_payload(output: &str) -> Value {
    let inspect_text = marker_section(output, "DBXDOCKER_INSPECT", Some("DBXDOCKER_LOGS"));
    let logs = marker_section(output, "DBXDOCKER_LOGS", None);
    json!({
        "logs": logs,
        "container": parse_inspect_output(inspect_text),
    })
}

/// True when a failed plain run is the docker-daemon socket permission
/// error — the only failure shape that justifies the sudo fallback. Every
/// other failure must stay terminal: retrying a half-executed action with
/// sudo could double-apply a state change.
pub fn is_daemon_permission_failure(exit_code: i32, output: &str) -> bool {
    exit_code != 0 && output.to_ascii_lowercase().contains("permission denied")
}

// —— Container stats (docker/stats) ————————————————————————————

/// `"0.15%"` → 0.15; `"--"`/empty/garbage → 0. Docker prints `--` for
/// stopped containers in some versions, so this must never fail.
pub fn parse_percent(text: &str) -> f64 {
    let trimmed = text.trim().trim_end_matches('%').trim();
    let value = trimmed.parse::<f64>().unwrap_or(0.0);
    if value.is_finite() && value >= 0.0 {
        value
    } else {
        0.0
    }
}

/// Docker size strings → bytes. The CLI mixes decimal (`kB`, `MB`) and
/// binary (`KiB`, `MiB`) units, so each unit keeps its own factor; unknown
/// or empty units fall back to a raw byte count.
pub fn parse_size(text: &str) -> u64 {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed == "--" {
        return 0;
    }
    let split = trimmed
        .find(|character: char| !(character.is_ascii_digit() || character == '.'))
        .unwrap_or(trimmed.len());
    let (number, unit) = trimmed.split_at(split);
    let value = number.parse::<f64>().unwrap_or(0.0);
    let factor = match unit.trim() {
        "kB" | "KB" => 1e3,
        "KiB" => 1024.0,
        "MB" => 1e6,
        "MiB" => 1024.0 * 1024.0,
        "GB" => 1e9,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "TB" => 1e12,
        "TiB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => 1.0,
    };
    if !value.is_finite() || value < 0.0 {
        return 0;
    }
    (value * factor).round() as u64
}

/// `"1.5MiB / 7.6GiB"` → (used, limit); missing halves degrade to 0.
pub fn parse_size_pair(text: &str) -> (u64, u64) {
    match text.split_once('/') {
        Some((used, limit)) => (parse_size(used), parse_size(limit)),
        None => (parse_size(text), 0),
    }
}

/// Assembles the `docker/stats` snapshot. A JSON stats row wins; otherwise
/// the merged stderr text distinguishes "container is not running" (daemon
/// reachable, monitor shows the stopped state) from "permission denied"
/// (the Quick Sudo retry trigger). Everything else is an unavailable
/// snapshot carrying the last error line for the panel hint.
pub fn stats_payload(output: &str) -> Value {
    let section = marker_section(output, "DBXDOCKER_STATS", None);
    if let Some(row) = section.lines().find_map(|line| {
        serde_json::from_str::<Value>(line.trim())
            .ok()
            .filter(Value::is_object)
    }) {
        let field = |name: &str| {
            row.get(name)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        let (mem_used, mem_limit) = parse_size_pair(&field("MemUsage"));
        let (net_rx, net_tx) = parse_size_pair(&field("NetIO"));
        let (block_read, block_write) = parse_size_pair(&field("BlockIO"));
        return json!({
            "available": true,
            "needsSudo": false,
            "running": true,
            "cpuPercent": parse_percent(&field("CPUPerc")),
            "memPercent": parse_percent(&field("MemPerc")),
            "memUsedBytes": mem_used,
            "memLimitBytes": mem_limit,
            "netRxBytes": net_rx,
            "netTxBytes": net_tx,
            "blockReadBytes": block_read,
            "blockWriteBytes": block_write,
            "pids": field("PIDs").trim().parse::<u64>().unwrap_or(0),
        });
    }
    let lowered = section.to_ascii_lowercase();
    if lowered.contains("permission denied") {
        return json!({ "available": false, "needsSudo": true, "running": false });
    }
    if lowered.contains("is not running") || lowered.contains("no such container") {
        return json!({ "available": true, "needsSudo": false, "running": false });
    }
    let error = section
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or_default();
    json!({
        "available": false,
        "needsSudo": false,
        "running": false,
        "error": error,
    })
}

/// Readable error when even the Quick Sudo fallback failed; points at the
/// configuration surface instead of leaking raw sudo noise.
pub fn sudo_fallback_error(error: String) -> String {
    format!(
        "{error}. Docker actions need daemon permission: add the user to the \
         docker group on the host, or configure Quick Sudo for this connection \
         (connection settings > Quick Sudo) so the panel can elevate."
    )
}
