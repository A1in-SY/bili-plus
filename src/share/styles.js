export const shareStyles = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  color: #333;
}
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  z-index: 2147483646;
  display: flex;
  align-items: center;
  justify-content: center;
}
.popup {
  background: #fff;
  border-radius: 12px;
  width: min(380px, calc(100vw - 24px));
  max-height: min(520px, calc(100vh - 24px));
  display: flex;
  flex-direction: column;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
  overflow: hidden;
}
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid #eee;
  flex-shrink: 0;
}
.header-title {
  font-size: 16px;
  font-weight: 600;
}
.header-back {
  cursor: pointer;
  font-size: 14px;
  color: #00a1d6;
  display: none;
  border: none;
  background: transparent;
  padding: 0;
}
.header-back.visible { display: inline; }
.header-close {
  cursor: pointer;
  font-size: 20px;
  color: #999;
  border: none;
  background: none;
  line-height: 1;
}
.header-close:hover { color: #333; }
.search-bar {
  padding: 8px 16px;
  border-bottom: 1px solid #eee;
  display: none;
  flex-shrink: 0;
}
.search-bar.visible { display: block; }
.search-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-size: 13px;
  outline: none;
  box-sizing: border-box;
}
.search-input:focus { border-color: #00a1d6; }
.user-list {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.user-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 10px 16px;
  cursor: pointer;
  gap: 10px;
  text-align: left;
  font: inherit;
  color: inherit;
  background: transparent;
  border: none;
}
.user-item:not([aria-disabled="true"]):hover { background: #f6f7f8; }
.user-item.selected { background: #f0f9ff; }
.user-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: #eee;
}
.user-name {
  flex: 1;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.user-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-check {
  width: 20px;
  height: 20px;
  border: 2px solid #ddd;
  border-radius: 50%;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
}
.user-item.selected .user-check {
  border-color: #00a1d6;
  background: #00a1d6;
}
.user-item.selected .user-check::after {
  content: '';
  width: 6px;
  height: 10px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
  margin-top: -2px;
}
.more-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 12px;
  color: #00a1d6;
  cursor: pointer;
  background: transparent;
  border: none;
  border-top: 1px solid #eee;
  font-size: 13px;
}
.more-btn:hover { background: #f6f7f8; }
.footer {
  border-top: 1px solid #eee;
  padding: 12px 16px;
  flex-shrink: 0;
}
.message-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-size: 13px;
  outline: none;
  resize: none;
  box-sizing: border-box;
  min-height: 36px;
  max-height: 80px;
}
.message-input:focus { border-color: #00a1d6; }
.send-btn {
  width: 100%;
  margin-top: 10px;
  padding: 10px;
  border: none;
  border-radius: 8px;
  background: #00a1d6;
  color: #fff;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s;
}
.send-btn:hover { background: #0091c2; }
.send-btn:disabled {
  background: #ccc;
  cursor: not-allowed;
}
.toast {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  padding: 10px 20px;
  border-radius: 8px;
  font-size: 13px;
  z-index: 10;
  pointer-events: none;
  max-width: 280px;
  text-align: center;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.recent-tag {
  flex-shrink: 0;
  background: #FFF0F5;
  color: #FF69B4;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  white-space: nowrap;
}
.combo-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  flex-shrink: 0;
  overflow: hidden;
  background: #e0e0e0;
  display: grid;
  gap: 1px;
}
.combo-avatar.g2 {
  grid-template-columns: 1fr 1fr;
}
.combo-avatar.g3 {
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
}
.combo-avatar.g3 img:nth-child(3) {
  grid-column: 1 / -1;
  justify-self: center;
}
.combo-avatar.g4 {
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
}
.combo-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.loading {
  text-align: center;
  padding: 20px;
  color: #999;
}
.empty {
  text-align: center;
  padding: 30px 20px;
  color: #999;
}
.card-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 6px 0 8px;
  font-size: 12px;
  color: #666;
}
.card-mode-label {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.card-set-btn {
  color: #00a1d6;
  cursor: pointer;
  border: none;
  background: none;
  font-size: 12px;
  padding: 0;
}
.card-set-btn:hover { text-decoration: underline; }
.card-settings {
  display: none;
  border-top: 1px dashed #ddd;
  padding: 8px 0 2px;
}
.card-settings.open { display: block; }
.card-settings .row { margin: 6px 0; text-align: center; }
.card-settings .hint { font-size: 12px; color: #666; margin-top: 4px; line-height: 1.5; }
.card-settings .ok-btn {
  background: #00a1d6;
  color: #fff;
  border: none;
  border-radius: 6px;
  padding: 5px 12px;
  cursor: pointer;
  font-size: 12px;
  margin-right: 6px;
}
.card-settings .ok-btn:hover { background: #0091c2; }
.card-settings .qr-box { text-align: center; margin-top: 6px; }
.user-item:focus-visible, .more-btn:focus-visible, .header-back:focus-visible { outline: 2px solid #00a1d6; outline-offset: -2px; }
.user-list .user-item[aria-disabled="true"] { cursor: default; }
.user-status {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}
.user-status svg {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}
.user-status.sent {
  background: #edf9f1;
  color: #15803d;
  border: 1px solid #cdecd7;
}
.user-status.uncertain {
  background: #fff7e6;
  color: #b45309;
  border: 1px solid #f9e2b3;
}
.card-settings .qr-box canvas { display: block; margin: 0 auto; max-width: 100%; }
.overlay[data-binding-only] .user-list,
.overlay[data-binding-only] .search-bar,
.overlay[data-binding-only] .card-bar,
.overlay[data-binding-only] .message-input,
.overlay[data-binding-only] .send-btn { display: none; }
`;
