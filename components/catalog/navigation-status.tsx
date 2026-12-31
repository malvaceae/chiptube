import { useEffect, useState } from "react";

function DelayedMessage({ message }: { message: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    // 先読みなどですぐに切り替わるときは表示も読み上げもしない。
    const timer = setTimeout(() => setVisible(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return visible ? <span>{message}</span> : null;
}

export function NavigationStatus({ pending, message }: { pending: boolean; message: string }) {
  return (
    <output className="navigationStatus">{pending && <DelayedMessage message={message} />}</output>
  );
}
