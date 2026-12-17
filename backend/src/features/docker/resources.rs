//! Read-only images/volumes/networks collection (`docker/resources`).
//!
//! Kept separate from [`crate::features::docker::collect_list_local`] so the
//! container list poll stays a single fast `docker ps` round-trip; resource
//! tabs load these on demand and a slow/failed resource query never delays
//! containers.

use super::*;

/// Local direct-exec collector: the three queries run concurrently, each
/// best-effort with its own cap, returning empty sections on failure.
pub async fn collect_resources_local(engine: &EngineConfig) -> Result<Value, String> {
    let Some(cli) = find_local_cli(&engine.cli) else {
        return Ok(resources_payload(""));
    };
    let endpoint = engine.endpoint.as_deref();
    let (images, volumes, networks) = tokio::join!(
        resource_output(&cli, &["images", "-a", "--format", IMAGES_FORMAT], endpoint),
        resource_output(
            &cli,
            &["volume", "ls", "--format", VOLUMES_FORMAT],
            endpoint
        ),
        resource_output(
            &cli,
            &["network", "ls", "--format", NETWORKS_FORMAT],
            endpoint
        ),
    );
    let output = format!(
        "DBXDOCKER_PROBE\n{IMAGES_MARKER}\n{images}\n\
         {VOLUMES_MARKER}\n{volumes}\n\
         {NETWORKS_MARKER}\n{networks}\n"
    );
    Ok(resources_payload(&output))
}

async fn resource_output(cli: &Path, args: &[&str], endpoint: Option<&str>) -> String {
    match run_local(cli, args, RESOURCE_TIMEOUT, endpoint).await {
        Ok((_, output)) => output,
        Err(_) => String::new(),
    }
}
