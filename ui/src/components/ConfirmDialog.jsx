import Modal, { ModalHead } from './Modal.jsx';

export default function ConfirmDialog({ title, desc, okText = '确定', danger, onClose, onOk }) {
  return (
    <Modal onClose={onClose}>
      <ModalHead title={title} onClose={onClose} />
      <div className="modal-body">
        <p style={{ margin: '4px 0 14px', color: 'var(--muted)', fontSize: '12.5px', lineHeight: 1.7 }}>{desc}</p>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          取消
        </button>
        <button className={'btn ' + (danger === false ? 'primary' : 'danger')} onClick={onOk}>
          {okText}
        </button>
      </div>
    </Modal>
  );
}