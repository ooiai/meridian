use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};
use tokio::sync::{OnceCell, watch};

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

// A flight owns no authorization. Readers share only immutable release content.
// The last reader drops the plaintext, even on cancellation.
type ReadKey = (i64, i64, bool);
type Read = OnceCell<super::Snapshot>;

#[derive(Default)]
pub(super) struct SnapshotReads(Mutex<HashMap<ReadKey, Weak<Read>>>);

impl SnapshotReads {
    pub fn join(&self, cluster: i64, release: i64, dynamic: bool) -> Arc<Read> {
        let key = (cluster, release, dynamic);
        let mut reads = self.0.lock().unwrap();
        if let Some(current) = reads.get(&key).and_then(Weak::upgrade) {
            return current;
        }
        reads.retain(|_, entry| entry.strong_count() > 0);
        let read = Arc::new(OnceCell::new());
        reads.insert(key, Arc::downgrade(&read));
        read
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_reads_are_scoped_and_drop_after_the_last_reader() {
        let reads = SnapshotReads::default();
        let current = reads.join(1, 10, true);
        assert!(Arc::ptr_eq(&current, &reads.join(1, 10, true)));
        assert!(!Arc::ptr_eq(&current, &reads.join(2, 10, true)));
        assert!(!Arc::ptr_eq(&current, &reads.join(1, 11, true)));
        assert!(!Arc::ptr_eq(&current, &reads.join(1, 10, false)));
        let weak = Arc::downgrade(&current);
        drop(current);
        assert!(weak.upgrade().is_none());
        assert!(reads.join(1, 10, true).get().is_none());
    }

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
