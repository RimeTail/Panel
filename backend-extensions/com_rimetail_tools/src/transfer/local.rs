use super::remote::Entry;
use axum::http::StatusCode;
use compact_str::{CompactString, ToCompactString};
use shared::{State, models::server::Server};
use tokio::io::AsyncRead;
use wings_api::client::{ApiHttpError, AsyncRequestReader, AsyncResponseReader, WingsClient};

const PAGE_ENTRIES: u64 = 500;

pub struct Local {
    client: WingsClient,
    server: uuid::Uuid,
    hidden: Vec<CompactString>,
}

fn split(path: &str) -> (CompactString, CompactString) {
    match path.rsplit_once('/') {
        Some(("", name)) => ("/".into(), name.into()),
        Some((parent, name)) => (parent.into(), name.into()),
        None => ("/".into(), path.into()),
    }
}

impl Local {
    pub async fn new(state: &State, server: &Server) -> Result<Self, anyhow::Error> {
        let hidden = server.subuser_ignored_files.clone().unwrap_or_default();
        let client = server
            .node
            .fetch_cached(&state.database)
            .await?
            .api_client(&state.database)
            .await?
            .ignoring(hidden.clone());

        Ok(Self {
            client,
            server: server.uuid,
            hidden,
        })
    }

    pub async fn list(&self, path: &str) -> Result<Vec<Entry>, anyhow::Error> {
        Ok(self.read_folder(path).await?)
    }

    pub async fn list_if_exists(&self, path: &str) -> Result<Vec<Entry>, anyhow::Error> {
        match self.read_folder(path).await {
            Err(ApiHttpError::Http(StatusCode::NOT_FOUND, _)) => Ok(Vec::new()),
            result => Ok(result?),
        }
    }

    async fn read_folder(&self, path: &str) -> Result<Vec<Entry>, ApiHttpError> {
        let mut entries = Vec::new();
        for page in 1.. {
            let query = wings_api::servers_server_files_list::get::Query {
                directory: Some(path.into()),
                ignored: Some(self.hidden.clone()),
                per_page: Some(PAGE_ENTRIES),
                page: Some(page),
                ..Default::default()
            };
            let listing = self
                .client
                .get_servers_server_files_list(self.server, &query)
                .await?;
            let is_last = listing.entries.is_empty() || page * PAGE_ENTRIES >= listing.total;
            entries.extend(listing.entries.into_iter().map(|entry| Entry {
                name: entry.name.to_string(),
                size: entry.size,
                directory: entry.directory,
                special: entry.symlink || !(entry.directory || entry.file),
            }));
            if is_last {
                break;
            }
        }

        Ok(entries)
    }

    pub async fn read(&self, path: &str) -> Result<AsyncResponseReader, anyhow::Error> {
        let query = wings_api::servers_server_files_contents::get::Query {
            file: Some(path.into()),
            download: Some(true),
            ignored: Some(self.hidden.clone()),
            ..Default::default()
        };

        Ok(self
            .client
            .get_servers_server_files_contents(self.server, &query)
            .await?)
    }

    pub async fn write(
        &self,
        path: &str,
        content: impl AsyncRead + Send + Unpin + 'static,
    ) -> Result<(), anyhow::Error> {
        let query = wings_api::servers_server_files_write::post::Query {
            file: Some(path.into()),
            ignored: Some(self.hidden.clone()),
            ..Default::default()
        };
        self.client
            .post_servers_server_files_write(self.server, AsyncRequestReader::new(content), &query)
            .await?;

        Ok(())
    }

    pub async fn make_directory(&self, path: &str) -> Result<(), anyhow::Error> {
        let (root, name) = split(path);
        self.client
            .post_servers_server_files_create_directory(
                self.server,
                &wings_api::servers_server_files_create_directory::post::RequestBody { root, name },
            )
            .await?;

        Ok(())
    }

    pub async fn delete(&self, path: &str) -> Result<(), anyhow::Error> {
        let (root, name) = split(path);
        self.client
            .post_servers_server_files_delete(
                self.server,
                &wings_api::servers_server_files_delete::post::RequestBody {
                    root,
                    files: vec![name],
                },
            )
            .await?;

        Ok(())
    }

    pub async fn replace(&self, from: &str, to: &str) -> Result<(), anyhow::Error> {
        self.delete(to).await?;
        let (root, from) = split(from);
        let (_, to) = split(to);
        let request = serde_json::from_value(serde_json::json!({
            "root": root,
            "files": [{ "from": from, "to": to }],
        }))?;
        let renamed = self
            .client
            .put_servers_server_files_rename(self.server, &request)
            .await?
            .renamed;
        if renamed != 1 {
            return Err(anyhow::anyhow!(
                "the new file stays at {} because the old one could not be replaced",
                from.to_compact_string()
            ));
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::split;

    #[test]
    fn parents_and_names_are_separated() {
        assert_eq!(split("/a/b/c.txt"), ("/a/b".into(), "c.txt".into()));
        assert_eq!(split("/c.txt"), ("/".into(), "c.txt".into()));
    }
}
