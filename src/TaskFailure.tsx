// Older tasks can end halfway through the traceback. Keep the original text
// available, without inferring a specific driver failure from an incomplete log.
export function TaskFailure({ message }: { message: string }) {
  const title = message.match(/^([^\r\n]+：)python(?:\.exe)? 执行失败/i)?.[1] ?? '';
  const log = message.slice(title.length);
  // A batch may contain failures for several pages. Never fold those together.
  if (log.length !== 500 || !log.includes('TransDhTask init') || !log.includes('local-model.py') ||
      !log.includes('Traceback') || /^[\w.]*Error: /m.test(log)) return message;
  return (
    <>
      {title}HeyGem 口型模型初始化失败。旧记录未保留完整原因，请先在服务器运行 nvidia-smi 检查显卡和驱动。
      <details>
        <summary>查看原始报错</summary>
        <pre>{message}</pre>
      </details>
    </>
  );
}
