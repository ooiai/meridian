import CryptoWorker from "./terminal-worker?worker";

export type Grant = {
  id: string;
  handshake: string;
  flow: boolean;
  metrics: boolean;
};

export async function beginChannel(server: string, host: string) {
  const worker = new CryptoWorker();
  try {
    const handshake = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(reject, 15000);
      worker.onerror = () => {
        clearTimeout(timer);
        reject(new Error("terminal worker"));
      };
      worker.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (!data.handshake) reject(new Error("terminal handshake"));
        else resolve(data.handshake);
      };
      worker.postMessage({ server, host });
    });
    return { worker, handshake };
  } catch (error) {
    worker.terminate();
    throw error;
  }
}
