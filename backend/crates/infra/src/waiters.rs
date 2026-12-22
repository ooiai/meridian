use std::{collections::HashMap, sync::Mutex};
use tokio::sync::watch;

pub(super) const LIMIT: usize = 2048;

#[derive(Default)]
pub(super) struct Waiters(Mutex<HashMap<i64, (watch::Sender<()>, usize)>>);

pub(super) struct Subscription<'a> {
    waiters: &'a Waiters,
    cluster: i64,
    pub receiver: watch::Receiver<()>,
}

impl Waiters {
    // Subscribe before reading PostgreSQL. A publish during the query must
    // remain visible even if the request has not started awaiting changed().
    pub fn subscribe(&self, cluster: i64) -> Subscription<'_> {
        let mut channels = self.0.lock().unwrap();
        let (sender, count) = channels
            .entry(cluster)
            .or_insert_with(|| (watch::channel(()).0, 0));
        *count += 1;
        Subscription {
            waiters: self,
            cluster,
            receiver: sender.subscribe(),
        }
    }

    pub fn notify(&self, cluster: i64) {
        let channels = self.0.lock().unwrap();
        if let Some((sender, _)) = channels.get(&cluster) {
            sender.send_replace(());
        }
    }

    pub fn reconnect(&self) {
        // Redis may have missed a publication while disconnected.
        for (sender, _) in self.0.lock().unwrap().values() {
            sender.send_replace(());
        }
    }
}

impl Drop for Subscription<'_> {
    fn drop(&mut self) {
        let mut channels = self.waiters.0.lock().unwrap();
        let (_, count) = channels.get_mut(&self.cluster).unwrap();
        *count -= 1;
        if *count == 0 {
            channels.remove(&self.cluster);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cluster_wakes_are_scoped_and_survive_the_query_race() {
        let waiters = Waiters::default();
        let mut a = waiters.subscribe(1);
        let mut other = waiters.subscribe(2);
        let second = waiters.subscribe(1);
        waiters.notify(1);
        assert!(second.receiver.has_changed().unwrap());
        drop(second);
        assert!(!other.receiver.has_changed().unwrap());
        a.receiver.changed().await.unwrap();
        assert!(!a.receiver.has_changed().unwrap());
        waiters.reconnect();
        assert!(a.receiver.has_changed().unwrap());
        other.receiver.changed().await.unwrap();
        drop(a);
        drop(other);
        assert!(waiters.0.lock().unwrap().is_empty());
    }
}
