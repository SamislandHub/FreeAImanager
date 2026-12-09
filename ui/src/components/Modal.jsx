import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api.js';

export default function Modal({ wide, onClose, children }) {
  useEffect(() => {
    api.setOverlay?.(true);
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      api.setOverlay?.(false);
    };
  }, []);

  return createPortal(
    <div className="modal-root" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')}>{children}</div>
    </div>,
    document.body
  );
}

export function ModalHead({ title, onClose }) {
  return (
    <div className="modal-head">
      <h3>{title}</h3>
      <button className="icon-btn" onClick={onClose}>
        ✕
      </button>
    </div>
  );
}