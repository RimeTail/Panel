use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const BUFFER_BYTES: usize = 128 * 1024;
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct Meter {
    pub bytes: AtomicU64,
    pub cancelled: CancellationToken,
}

pub async fn pump(
    input: &mut (impl AsyncRead + Unpin),
    output: &mut (impl AsyncWrite + Unpin),
    meter: &Meter,
) -> Result<(), anyhow::Error> {
    let mut moved = 0;
    let result = copy(input, output, meter, &mut moved).await;
    if result.is_err() {
        meter.bytes.fetch_sub(moved, Ordering::Relaxed);
    }

    result
}

async fn copy(
    input: &mut (impl AsyncRead + Unpin),
    output: &mut (impl AsyncWrite + Unpin),
    meter: &Meter,
    moved: &mut u64,
) -> Result<(), anyhow::Error> {
    let mut buffer = vec![0; BUFFER_BYTES];
    loop {
        let step = async {
            let length = input.read(&mut buffer).await?;
            output.write_all(&buffer[..length]).await?;
            Ok::<_, std::io::Error>(length)
        };
        let length = tokio::select! {
            biased;
            _ = meter.cancelled.cancelled() => return Err(anyhow::anyhow!("cancelled")),
            result = tokio::time::timeout(IDLE_TIMEOUT, step) => {
                result.map_err(|_| anyhow::anyhow!("the connection stopped moving data"))??
            }
        };
        if length == 0 {
            return Ok(());
        }
        *moved += length as u64;
        meter.bytes.fetch_add(length as u64, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::{BUFFER_BYTES, Meter, pump};
    use std::sync::atomic::Ordering;

    #[tokio::test]
    async fn every_byte_arrives_and_is_counted() {
        let source: Vec<u8> = (0..BUFFER_BYTES * 3 + 7).map(|index| index as u8).collect();
        let mut target = Vec::new();
        let meter = Meter::default();
        pump(&mut source.as_slice(), &mut target, &meter)
            .await
            .unwrap();
        assert_eq!(source, target);
        assert_eq!(meter.bytes.load(Ordering::Relaxed), source.len() as u64);
    }

    #[tokio::test]
    async fn a_cancelled_copy_stops() {
        let meter = Meter::default();
        meter.cancelled.cancel();
        assert!(
            pump(&mut [1u8].as_slice(), &mut Vec::new(), &meter)
                .await
                .is_err()
        );
    }
}
