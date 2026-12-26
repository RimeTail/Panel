use shared::{
    State,
    extensions::{
        Extension, ExtensionRouteBuilder, background_tasks::BackgroundTaskBuilder,
        index_html::IndexHtmlBuilder,
    },
};
use std::time::Duration;

mod alerts;
mod capacity;
mod deploy;
mod dns;
mod listing;
mod pack;
mod players;
mod routes;
mod setup;
mod split;
mod split_routes;
mod transfer;

const CLEANUP_INTERVAL: Duration = Duration::from_secs(600);
const LISTING_INTERVAL: Duration = Duration::from_secs(60);
const ALERT_INTERVAL: Duration = Duration::from_secs(15);
const FOLLOW_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct ExtensionStruct;

#[async_trait::async_trait]
impl Extension for ExtensionStruct {
    async fn initialize(&mut self, _state: State) {
        split::register_handlers();
        alerts::register_handlers();
    }

    async fn initialize_router(
        &mut self,
        state: State,
        builder: ExtensionRouteBuilder,
    ) -> ExtensionRouteBuilder {
        builder
            .add_client_server_api_router(|router| {
                router
                    .nest("/rimetail-subdomain", routes::router(&state))
                    .nest("/rimetail-split", split_routes::router(&state))
                    .nest("/rimetail-transfer", transfer::router(&state))
                    .nest("/rimetail-players", players::router(&state))
                    .nest("/rimetail-setup", setup::router(&state))
                    .nest("/rimetail-listing", listing::router(&state))
                    .nest("/rimetail-alerts", alerts::router(&state))
                    .nest("/rimetail-deploy", deploy::router(&state))
            })
            .add_admin_api_router(|router| {
                router.nest("/rimetail-capacity", capacity::router(&state))
            })
            .add_global_router(|router| {
                router
                    .nest("/api/rimetail-pack", pack::router(&state))
                    .nest("/api/rimetail-servers", listing::public_router(&state))
                    .nest("/api/rimetail-deploy", deploy::public_router(&state))
            })
    }

    async fn initialize_index_html(
        &mut self,
        _state: State,
        builder: IndexHtmlBuilder,
    ) -> IndexHtmlBuilder {
        builder.add_variable("addresses", |_| {
            Ok(serde_json::json!(dns::Zone::configured().is_some()))
        });

        builder
    }

    async fn initialize_background_tasks(
        &mut self,
        _state: State,
        builder: BackgroundTaskBuilder,
    ) -> BackgroundTaskBuilder {
        builder
            .add_task("rimetail_split_follow", async |state: State| {
                tokio::time::sleep(FOLLOW_INTERVAL).await;
                split::follow_parents(&state).await
            })
            .await;
        builder
            .add_task("rimetail_server_alerts", async |state: State| {
                tokio::time::sleep(ALERT_INTERVAL).await;
                alerts::watch(&state).await
            })
            .await;

        if dns::Zone::configured().is_some() {
            builder
                .add_task("rimetail_subdomain_cleanup", async |state: State| {
                    tokio::time::sleep(CLEANUP_INTERVAL).await;
                    dns::synchronize(&state).await
                })
                .await;
            builder
                .add_task("rimetail_listing_refresh", async |state: State| {
                    tokio::time::sleep(LISTING_INTERVAL).await;
                    listing::refresh(&state).await
                })
                .await;
        }

        builder
    }
}
