// Browser operations only. Both Axum and the console exporter use this table.
pub const CALLBACK: &str = "/auth/callback";

macro_rules! browser_posts {
    ($($variant:ident => $path:literal,)+) => {
        #[derive(Clone, Copy, PartialEq, Eq)]
        pub enum Operation { $($variant,)+ }

        impl Operation {
            pub const ALL: &[Self] = &[$(Self::$variant,)+];

            pub fn path(self) -> &'static str {
                match self { $(Self::$variant => $path,)+ }
            }
        }
    };
}

browser_posts! {
    Session => "/auth/session",
    Providers => "/auth/providers",
    Slider => "/auth/slider",
    Start => "/auth/start",
    SignIn => "/auth/signin",
    Logout => "/auth/logout",
    Verify => "/auth/verify",
    Password => "/auth/password",
    Member => "/auth/member",
    Manage => "/auth/manage",
    Schema => "/config/schema",
    Current => "/config/current",
    Draft => "/config/draft",
    Reorder => "/config/reorder",
    History => "/config/history",
    Compare => "/config/compare",
    Sync => "/config/sync",
    Preview => "/config/preview",
    Publish => "/config/publish",
    Activate => "/config/activate",
    Cancel => "/config/cancel",
    Instances => "/config/instances",
    Clients => "/config/clients",
    Register => "/config/register",
    Enrollment => "/config/enrollment",
    Rotate => "/config/rotate",
    CancelRotation => "/config/cancelrotation",
    Renewal => "/config/renewal",
    Revoke => "/config/revoke",
    Alerts => "/config/alerts",
    Incident => "/config/incident",
    Notifications => "/config/notifications",
    Notify => "/config/notify",
    Directory => "/config/directory",
    AccountActivity => "/config/accountactivity",
    Resource => "/config/resource",
    Template => "/config/template",
    Provision => "/config/provision",
    Operations => "/config/operations",
    Servers => "/config/servers",
    Terminal => "/config/terminal",
    Ssh => "/config/ssh",
    Docker => "/config/docker",
    DockerHost => "/config/dockerhost",
    DockerAction => "/config/dockeraction",
    Compose => "/config/compose",
    ComposeAction => "/config/composeaction",
    Backup => "/config/backup",
    Audit => "/config/audit",
}
