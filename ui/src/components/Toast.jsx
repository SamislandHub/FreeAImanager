import { useEffect, useState } from 'react';
import { onToast } from '../lib/toast.js';

export default function Toast() {
  const [msg, setMsg] = useState('');
  const [show, setShow] = useState(false);

  useEffect(
    () =>
      onToast((m) => {
        if (m) {
          setMsg(m);
          setShow(true);
        } else {
          setShow(false);
        }
      }),
    []
  );

  if (!msg) return null;
  return (
    <div className={'toast' + (show ? ' show' : '')} style={{ position: 'fixed' }}>
      {msg}
    </div>
  );
}