import { getAuth } from '../shared/auth.js';
import { CHANNEL, getSettings } from '../shared/client.js';
import { createLogger } from '../shared/logger.js';
import {
  createImagePaste,
  IMAGE_LIGHTBOX_SELECTOR,
  IMAGE_TRAY_SELECTOR,
  imagePasteStyles,
} from './image-paste.js';

const logger = createLogger('私信');

(async function biliWebImPlus() {
  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id || message?.channel !== CHANNEL) return false;
      if (message.type !== 'popup.detectTab') return false;
      sendResponse({ ok: true, data: { tab: 'im' } });
      return false;
    });
  }

  const settings = await getSettings().catch((error) => {
    logger.warn('设置加载失败', error);
    return null;
  });
  const quoteEnabled = Boolean(settings?.imQuoteEnabled);
  const imageEnabled = Boolean(settings?.imImageEnabled);
  const videoCardEnabled = Boolean(settings?.imVideoCardEnabled);
  if (!quoteEnabled && !imageEnabled && !videoCardEnabled) return;

  const CONFIG = Object.freeze({
    maxQuoteLength: 20,
    quotePrefix: '回复：',
    separator: '------------',
    menuLifetimeMs: 5000,
    sendCheckTimeoutMs: 1800,
    sendCheckIntervalMs: 80,
  });

  const state = {
    lastContextMessage: null,
    lastContextAt: 0,
    activeQuote: null,
    submitting: false,
    observer: null,
    scanQueued: false,
    noticeTimer: null,
    highlightTimer: null,
    contextPoint: null,
    quoteLocation: null,
  };

  const MESSAGE_SELECTOR = '[class*="_Msg_"]';
  const QUOTE_ACTION_SELECTOR = '[data-bili-im-plus-quote-action="true"]';
  const QUOTE_BANNER_SELECTOR = '[data-bili-im-plus-quote-banner="true"]';
  const QUOTE_HOST_SELECTOR = '[data-bili-im-plus-quote-host="true"]';
  const LINKED_QUOTE_SELECTOR = '[data-bili-im-plus-reference-key]';
  const QUOTE_TARGET_SELECTOR = '[data-bili-im-plus-quote-target="true"]';
  const SELF_MESSAGE_SELECTOR = '[class*="_MsgIsMe_"]';
  const RENDERED_QUOTE_SELECTOR = '[data-bili-im-plus-quote-rendered="true"]';
  const TAG_OFFSET = 0xE0000;
  const TAG_MIN = 0xE0020;
  const TAG_MAX = 0xE007E;
  const TAG_END = 0xE007F;
  const TAG_CHARACTERS_RE = /[\u{E0020}-\u{E007F}]/gu;
  const REFERENCE_PAYLOAD_PREFIX = 'BI2';

  function classNameOf(element) {
    return typeof element?.className === 'string' ? element.className : '';
  }

  function cleanText(value) {
    return String(value || '')
      .replace(TAG_CHARACTERS_RE, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function normalizeMessageKey(value) {
    const key = String(value || '').trim();
    if (!/^\d{1,30}$/.test(key)) return '';
    try {
      return BigInt(key).toString();
    } catch (_error) {
      return '';
    }
  }

  function referenceChecksum(value) {
    let checksum = 0;
    for (const char of value) {
      checksum = ((checksum * 31) + char.charCodeAt(0)) & 0xFFF;
    }
    return checksum.toString(36).padStart(3, '0');
  }

  function decimalToBase36(value) {
    const key = normalizeMessageKey(value);
    return key ? BigInt(key).toString(36) : '';
  }

  function base36ToDecimal(value) {
    if (!/^[0-9a-z]{1,20}$/.test(value)) return '';
    let result = 0n;
    for (const char of value) {
      const digit = parseInt(char, 36);
      result = (result * 36n) + BigInt(digit);
    }
    return normalizeMessageKey(result.toString());
  }

  function encodeTaggedPayload(payload) {
    const taggedPayload = Array.from(payload, (char) => (
      String.fromCodePoint(TAG_OFFSET + char.charCodeAt(0))
    )).join('');
    return `${taggedPayload}${String.fromCodePoint(TAG_END)}`;
  }

  function encodeHiddenToken(token) {
    return encodeTaggedPayload(`${REFERENCE_PAYLOAD_PREFIX}:${token}`);
  }

  function parseHiddenToken(payload) {
    const prefix = `${REFERENCE_PAYLOAD_PREFIX}:`;
    if (!payload.startsWith(prefix)) return null;
    const token = payload.slice(prefix.length);
    if (token === 'P+') return { type: 'prefix-start' };
    if (token === 'P-') return { type: 'prefix-end' };
    if (token === 'S+') return { type: 'separator-start' };
    if (token === 'S-') return { type: 'separator-end' };
    const match = token.match(/^R:([0-9a-z]{1,20})\.([0-9a-z]{3})$/);
    if (!match) return null;
    const key = base36ToDecimal(match[1]);
    if (!key || referenceChecksum(key) !== match[2]) return null;
    return { type: 'reference', key };
  }

  function decodeStructuredText(value) {
    let payload = '';
    let visible = '';
    const tokens = [];
    for (const char of String(value || '')) {
      const codePoint = char.codePointAt(0);
      if (codePoint >= TAG_MIN && codePoint <= TAG_MAX) {
        payload += String.fromCharCode(codePoint - TAG_OFFSET);
        continue;
      }
      if (codePoint === TAG_END) {
        const token = parseHiddenToken(payload);
        if (token) tokens.push({ ...token, index: visible.length });
        payload = '';
        continue;
      }
      if (payload) payload = '';
      visible += char;
    }
    return { visible, tokens };
  }

  function parseStructuredQuote(value) {
    const decoded = decodeStructuredText(value);
    const { visible, tokens } = decoded;
    const prefixStart = tokens.find((token) => token.type === 'prefix-start');
    const prefixEnd = tokens.find((token) => token.type === 'prefix-end');
    const separatorStart = tokens.find((token) => token.type === 'separator-start');
    const separatorEnd = tokens.find((token) => token.type === 'separator-end');
    const reference = tokens.find((token) => token.type === 'reference');
    if (!prefixStart || !prefixEnd || !separatorStart || !separatorEnd ||
        prefixStart.index !== 0 || prefixStart.index >= prefixEnd.index ||
        prefixEnd.index > separatorStart.index || separatorStart.index >= separatorEnd.index ||
        prefixStart.index > prefixEnd.index || separatorEnd.index > visible.length) {
      return null;
    }
    const quote = cleanText(visible.slice(prefixEnd.index, separatorStart.index));
    const reply = cleanText(visible.slice(separatorEnd.index));
    if (!quote || !reply) return null;
    return {
      quote,
      reply,
      msgKey: reference?.key || '',
    };
  }

  function encodeQuoteReference(messageKey) {
    const key = normalizeMessageKey(messageKey);
    if (!key) return '';
    const encodedKey = decimalToBase36(key);
    return encodeHiddenToken(`R:${encodedKey}.${referenceChecksum(key)}`);
  }

  function encodeStructuredQuote(quote, reply) {
    const reference = encodeQuoteReference(quote.msgKey);
    return [
      encodeHiddenToken('P+'),
      CONFIG.quotePrefix,
      encodeHiddenToken('P-'),
      quote.text,
      '\n',
      encodeHiddenToken('S+'),
      CONFIG.separator,
      encodeHiddenToken('S-'),
      '\n',
      reply,
      reference,
    ].join('');
  }

  function truncate(value) {
    return Array.from(cleanText(value)).slice(0, CONFIG.maxQuoteLength).join('');
  }

  function isVisible(element) {
    if (!(element instanceof Element)) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function isMessageElement(element) {
    if (!(element instanceof Element)) return false;
    // B站目前使用 CSS module class，例如 `_Msg_o7f0t_1`；构建后缀会随版本变化。
    return /(?:^|\s)_Msg_[a-z0-9]+_\d+(?:\s|$)/.test(classNameOf(element));
  }

  function findMessageElement(target) {
    if (!(target instanceof Element)) return null;
    let current = target;
    while (current && current !== document.documentElement) {
      if (isMessageElement(current)) return current;
      current = current.parentElement;
    }
    return null;
  }

  function contentTypeOf(message) {
    return message
      .querySelector('[class*="_Msg__Content_"][data-content-type]')
      ?.getAttribute('data-content-type') || '';
  }

  function messageKeyOf(message) {
    if (!(message instanceof Element)) return '';
    const content = message.matches('[data-msg-key]')
      ? message
      : message.querySelector('[data-msg-key]');
    return normalizeMessageKey(content?.getAttribute('data-msg-key'));
  }

  function hasVideoCard(message) {
    return Boolean(message.querySelector([
      'a[href*="/video/"]',
      'a[href*="b23.tv/"]',
      '[data-bvid]',
      '[data-aid]',
      '[class*="VideoCard"]',
      '[class*="video-card"]',
      '[class*="_Video"]',
    ].join(',')));
  }

  function firstNonGenericTitle(values) {
    const generic = new Set(['视频', '打开视频', '查看视频', '播放', '分享视频']);
    for (const value of values) {
      const title = cleanText(value);
      if (title && !generic.has(title)) return title;
    }
    return '';
  }

  function extractVideoTitle(message) {
    const card = message.querySelector([
      '[data-bvid]',
      '[data-aid]',
      '[class*="VideoCard"]',
      '[class*="video-card"]',
      '[class*="_Video"]',
      'a[href*="/video/"]',
      'a[href*="b23.tv/"]',
    ].join(',')) || message.querySelector('[class*="_Msg__Content_"][data-content-type]');
    if (!card) return '';

    const titleNodes = [
      card.querySelector('[data-title]'),
      card.querySelector('[class*="title"], [class*="Title"]'),
      card.matches('[data-title]') ? card : null,
      card.matches('[title]') ? card : null,
      card,
    ].filter(Boolean);

    const values = [];
    for (const node of titleNodes) {
      values.push(
        node.getAttribute?.('data-title'),
        node.getAttribute?.('title'),
        node.getAttribute?.('aria-label'),
        node.textContent,
      );
    }
    return firstNonGenericTitle(values);
  }

  function extractTextContent(message) {
    const renderedReply = message.querySelector('.bili-im-plus-message-reply');
    if (renderedReply) return cleanText(renderedReply.innerText || renderedReply.textContent);
    const contentNodes = Array.from(message.querySelectorAll('[class*="_Msg__Content_"]'));
    const sourceNodes = contentNodes.length ? contentNodes : [message.cloneNode(true)];
    if (!contentNodes.length) {
      const fallback = sourceNodes[0];
      fallback.querySelectorAll('[class*="Time"], [class*="time"], button, [role="button"]').forEach((node) => node.remove());
    }
    const values = sourceNodes
      .map((node) => cleanText(node.innerText || node.textContent))
      .filter(Boolean);
    return Array.from(new Set(values)).join('\n');
  }

  function extractMessage(message) {
    if (!message || !isMessageElement(message)) return null;

    const contentType = contentTypeOf(message);
    const isVideo = contentType === 'video' || contentType === 'upload-video' ||
      (contentType === 'share' && hasVideoCard(message)) ||
      (!contentType && hasVideoCard(message));
    if (isVideo) {
      const videoTitle = extractVideoTitle(message);
      if (!videoTitle) return null;
      return {
        kind: 'video',
        text: truncate(videoTitle),
        msgKey: messageKeyOf(message),
        element: message,
      };
    }

    // data-content-type 由 B站消息组件输出，可阻止图片、文章、通知等卡片误入文字引用。
    if (contentType && contentType !== 'text') return null;

    // 图片、语音、文件等消息不会有可用的文字内容；带 emoji 的文字消息仍然保留。
    const text = truncate(extractTextContent(message));
    if (!text) return null;
    return {
      kind: 'text',
      text,
      msgKey: messageKeyOf(message),
      element: message,
    };
  }

  function findEditor() {
    const selectors = [
      '.content-input',
      '[contenteditable="true"]',
      'textarea',
    ];
    for (const selector of selectors) {
      const candidates = Array.from(document.querySelectorAll(selector));
      const editor = candidates.find((candidate) => {
        if (!isVisible(candidate)) return false;
        if (candidate.closest('[data-bili-im-plus-quote-banner="true"]')) return false;
        if (candidate.closest(IMAGE_TRAY_SELECTOR)) return false;
        if (candidate.closest(IMAGE_LIGHTBOX_SELECTOR)) return false;
        const hint = `${candidate.getAttribute('placeholder') || ''} ${classNameOf(candidate)}`;
        return !/搜索|search/i.test(hint);
      });
      if (editor) return editor;
    }
    return null;
  }

  function readEditor(editor) {
    if (!editor) return '';
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      return cleanText(editor.value);
    }
    return cleanText(editor.innerText || editor.textContent);
  }

  function editorHasContent(editor) {
    if (!editor) return false;
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      return editor.value.length > 0;
    }
    // B站用 img 表示输入中的 emoji；只判断 innerText 会把 emoji 误认为空内容。
    if (editor.querySelector('img')) return true;
    return Boolean((editor.textContent || '').replace(/[\s\u200b]/g, ''));
  }

  function dispatchInput(editor) {
    try {
      editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
      }));
    } catch (_error) {
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function writeEditor(editor, value) {
    if (!editor) return;
    editor.focus();
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const prototype = Object.getPrototypeOf(editor);
      const valueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (valueSetter) valueSetter.call(editor, value);
      else editor.value = value;
    } else {
      editor.innerText = value;
    }
    dispatchInput(editor);
  }

  function removeQuoteBanners() {
    document.querySelectorAll(QUOTE_BANNER_SELECTOR).forEach((banner) => banner.remove());
    document.querySelectorAll(QUOTE_HOST_SELECTOR).forEach((host) => {
      delete host.dataset.biliImPlusQuoteHost;
    });
  }

  function quoteMountFor(editor) {
    const richTextRoot = editor.closest('.brt-root');
    if (richTextRoot?.parentElement) {
      return {
        container: richTextRoot.parentElement,
        before: richTextRoot,
        host: richTextRoot.parentElement,
      };
    }
    return {
      container: editor.parentElement,
      before: editor,
      host: null,
    };
  }

  function renderQuoteBanner() {
    const existing = document.querySelector(QUOTE_BANNER_SELECTOR);
    if (state.activeQuote && state.quoteLocation !== location.href) {
      clearQuote();
      return;
    }
    if (!state.activeQuote) {
      if (existing) removeQuoteBanners();
      return;
    }
    const editor = findEditor();
    if (!editor?.parentElement) return;
    const mount = quoteMountFor(editor);

    const existingContent = existing?.querySelector('.bili-im-plus-quote-content');
    if (existing && existing.parentElement === mount.container &&
        existing.nextElementSibling === mount.before &&
        existingContent?.textContent === state.activeQuote.text) {
      return;
    }
    removeQuoteBanners();
    if (mount.host) mount.host.dataset.biliImPlusQuoteHost = 'true';

    const banner = document.createElement('div');
    banner.className = 'bili-im-plus-quote-banner';
    banner.dataset.biliImPlusQuoteBanner = 'true';

    const header = document.createElement('div');
    header.className = 'bili-im-plus-quote-header';
    const label = document.createElement('span');
    label.textContent = state.activeQuote.kind === 'video' ? '引用视频' : '引用消息';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'bili-im-plus-quote-close';
    close.title = '取消引用';
    close.setAttribute('aria-label', '取消引用');
    close.textContent = '×';
    close.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      clearQuote();
      editor.focus();
    });
    header.append(label, close);

    const content = document.createElement('div');
    content.className = 'bili-im-plus-quote-content';
    content.textContent = state.activeQuote.text;
    banner.append(header, content);
    mount.container.insertBefore(banner, mount.before);
  }

  function clearQuote() {
    state.activeQuote = null;
    state.submitting = false;
    state.quoteLocation = null;
    removeQuoteBanners();
  }

  function showNotice(message, duration = 2200) {
    let notice = document.querySelector('[data-bili-im-plus-notice="true"]');
    if (!notice) {
      notice = document.createElement('div');
      notice.className = 'bili-im-plus-notice';
      notice.dataset.biliImPlusNotice = 'true';
      notice.setAttribute('role', 'status');
      document.body.appendChild(notice);
    }
    notice.textContent = message;
    notice.hidden = false;
    window.clearTimeout(state.noticeTimer);
    state.noticeTimer = window.setTimeout(() => {
      notice.hidden = true;
    }, duration);
  }

  const imagePaste = createImagePaste({
    findEditor,
    isVisible,
    classNameOf,
    cleanText,
    showNotice,
    imageEnabled,
    videoCardEnabled,
  });

  function applyQuote(message) {
    const quote = message?.kind && message?.text
      ? message
      : extractMessage(message?.element || message);
    if (!quote) return;
    state.activeQuote = { kind: quote.kind, text: quote.text, msgKey: quote.msgKey || '' };
    state.quoteLocation = location.href;
    renderQuoteBanner();
    const editor = findEditor();
    if (editor) editor.focus();
  }

  function actionText(element) {
    return cleanText(element.innerText || element.textContent);
  }

  function findDeleteAction() {
    const preferred = Array.from(document.querySelectorAll([
      'button',
      '[role="menuitem"]',
      'li',
      '[class*="menu"]',
      '[class*="Menu"]',
    ].join(',')));
    const fallback = Array.from(document.querySelectorAll('body *'));
    const candidates = [...preferred, ...fallback]
      .filter((element, index, all) => all.indexOf(element) === index)
      .filter((element) => isVisible(element) && actionText(element) === '删除');
    const leaf = candidates.sort((a, b) => {
      if (!state.contextPoint) return actionText(a).length - actionText(b).length;
      const distance = (element) => {
        const rect = element.getBoundingClientRect();
        const x = Math.max(rect.left, Math.min(state.contextPoint.x, rect.right));
        const y = Math.max(rect.top, Math.min(state.contextPoint.y, rect.bottom));
        return Math.hypot(x - state.contextPoint.x, y - state.contextPoint.y);
      };
      return distance(a) - distance(b);
    })[0];
    if (!leaf) return null;
    return leaf.closest('button,[role="menuitem"],li') || leaf;
  }

  function removeStaleQuoteActions() {
    document.querySelectorAll(QUOTE_ACTION_SELECTOR).forEach((action) => {
      if (!isVisible(action) || !state.lastContextMessage ||
          Date.now() - state.lastContextAt > CONFIG.menuLifetimeMs) {
        action.remove();
      }
    });
  }

  function ensureQuoteAction() {
    removeStaleQuoteActions();
    const context = state.lastContextMessage;
    if (!context || Date.now() - state.lastContextAt > CONFIG.menuLifetimeMs) return;
    if (!context.text || !context.kind) return;

    const deleteAction = findDeleteAction();
    if (!deleteAction) return;
    const menu = deleteAction.parentElement;
    if (!menu || menu.querySelector(QUOTE_ACTION_SELECTOR)) return;

    const quoteAction = deleteAction.cloneNode(true);
    quoteAction.dataset.biliImPlusQuoteAction = 'true';
    quoteAction.removeAttribute('id');
    quoteAction.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
    quoteAction.replaceChildren(document.createTextNode('引用'));
    quoteAction.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      applyQuote(context);
      menu.remove();
    }, true);
    menu.insertBefore(quoteAction, deleteAction);
  }

  function queueScan() {
    if (state.scanQueued) return;
    state.scanQueued = true;
    window.setTimeout(() => {
      state.scanQueued = false;
      if (quoteEnabled) {
        ensureQuoteAction();
        enhanceQuotedMessages();
        if (state.activeQuote) renderQuoteBanner();
      }
      imagePaste.sync();
    }, 0);
  }

  function isSendControl(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest(IMAGE_TRAY_SELECTOR)) return false;
    if (target.closest(IMAGE_LIGHTBOX_SELECTOR)) return false;
    const control = target.closest('button,[role="button"],[class*="SendBtn"],[class*="send-btn"],[class*="sendBtn"]');
    if (!control || !isVisible(control)) return false;
    return /^发送(?:\s*\(\d+\))?$/.test(actionText(control));
  }

  function prepareSubmission(event) {
    if (!state.activeQuote || state.submitting) return;
    const editor = findEditor();
    if (!editor) return;
    const reply = readEditor(editor);
    if (!reply) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showNotice('请先输入回复内容');
      return;
    }

    const composed = encodeStructuredQuote(state.activeQuote, reply);
    state.submitting = true;
    writeEditor(editor, composed);

    const deadline = Date.now() + CONFIG.sendCheckTimeoutMs;
    const check = () => {
      const currentEditor = findEditor() || editor;
      const current = readEditor(currentEditor);
      if (!current) {
        clearQuote();
        return;
      }
      if (Date.now() >= deadline) {
        writeEditor(currentEditor, reply);
        state.submitting = false;
        renderQuoteBanner();
        return;
      }
      window.setTimeout(check, CONFIG.sendCheckIntervalMs);
    };
    window.setTimeout(check, CONFIG.sendCheckIntervalMs);
  }

  function handleSendTrigger(event) {
    const editor = findEditor();
    if (!editor) return;
    if (!imagePaste.hasImages()) {
      prepareSubmission(event);
      return;
    }
    if (imagePaste.isSending()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showNotice('当前附件正在发送，请稍候');
      return;
    }
    const hasText = editorHasContent(editor);
    if (hasText && editor.closest('[data-bili-im-plus-has-images]')?.querySelector('[class*="_IsOverflow_"]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showNotice('文字内容超出长度限制，请删减后再发送');
      return;
    }
    if (hasText && state.activeQuote && !readEditor(editor)) {
      prepareSubmission(event);
      return;
    }
    const job = imagePaste.prepareSend();
    if (!job) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!hasText) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void imagePaste.flushSend(job);
      return;
    }
    prepareSubmission(event);
    if (event.defaultPrevented) return;
    void imagePaste.flushSend(job);
  }

  function prepareSend(event) {
    if (!isSendControl(event.target)) return;
    handleSendTrigger(event);
  }

  function prepareSendShortcut(event) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    const editor = findEditor();
    if (!editor || (event.target !== editor && !editor.contains(event.target))) return;
    handleSendTrigger(event);
  }

  function cancelQuoteWithBackspace(event) {
    if (!state.activeQuote || event.key !== 'Backspace' || event.isComposing || event.keyCode === 229) return;
    const editor = findEditor();
    if (!editor || (event.target !== editor && !editor.contains(event.target))) return;
    if (editorHasContent(editor)) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    clearQuote();
    editor.focus();
  }

  function createStructuredQuoteView(frame) {
    const root = document.createElement('div');
    root.className = 'bili-im-plus-structured-quote';

    const quoteBox = document.createElement('div');
    quoteBox.className = 'bili-im-plus-message-quote';
    quoteBox.dataset.biliImPlusQuoteTarget = 'true';
    const quoteLabel = document.createElement('div');
    quoteLabel.className = 'bili-im-plus-message-quote-label';
    quoteLabel.textContent = '引用消息';
    const quoteText = document.createElement('div');
    quoteText.className = 'bili-im-plus-message-quote-text';
    quoteText.textContent = frame.quote;
    quoteBox.append(quoteLabel, quoteText);

    const replyBox = document.createElement('div');
    replyBox.className = 'bili-im-plus-message-reply';
    replyBox.textContent = frame.reply;

    root.append(quoteBox, replyBox);
    return root;
  }

  function enhanceQuotedMessages() {
    const contents = document.querySelectorAll('[data-content-type="text"][data-msg-key]');
    contents.forEach((content) => {
      if (content.matches(RENDERED_QUOTE_SELECTOR)) return;
      const raw = content.innerText || content.textContent || '';
      const frame = parseStructuredQuote(raw);
      if (!frame) {
        delete content.dataset.biliImPlusReferenceKey;
        return;
      }
      content.dataset.biliImPlusQuoteRendered = 'true';
      if (frame.msgKey) content.dataset.biliImPlusReferenceKey = frame.msgKey;
      else delete content.dataset.biliImPlusReferenceKey;
      content.replaceChildren(createStructuredQuoteView(frame));
    });
  }

  function findLoadedMessageByKey(messageKey, sourceContent) {
    const sourceMessage = findMessageElement(sourceContent);
    return Array.from(document.querySelectorAll('[data-msg-key]')).find((content) => {
      const message = findMessageElement(content);
      return content !== sourceContent && message && message !== sourceMessage &&
        messageKeyOf(content) === messageKey;
    }) || null;
  }

  function highlightMessage(message) {
    document.querySelectorAll('.bili-im-plus-target-highlight').forEach((element) => {
      element.classList.remove('bili-im-plus-target-highlight');
    });
    window.clearTimeout(state.highlightTimer);
    message.classList.remove('bili-im-plus-target-highlight');
    void message.offsetWidth;
    message.classList.add('bili-im-plus-target-highlight');
    state.highlightTimer = window.setTimeout(() => {
      message.classList.remove('bili-im-plus-target-highlight');
    }, 1800);
  }

  function locateQuotedMessage(sourceContent) {
    const messageKey = normalizeMessageKey(sourceContent?.dataset.biliImPlusReferenceKey);
    if (!messageKey) return;
    const targetContent = findLoadedMessageByKey(messageKey, sourceContent);
    const targetMessage = findMessageElement(targetContent);
    if (!targetMessage) {
      showNotice('原消息尚未加载');
      return;
    }
    targetMessage.scrollIntoView({ behavior: 'smooth', block: 'center' });
    highlightMessage(targetMessage);
  }

  function locateQuoteOnClick(event) {
    if (!(event.target instanceof Element)) return;
    const quoteTarget = event.target.closest(QUOTE_TARGET_SELECTOR);
    if (!quoteTarget) return;
    const content = quoteTarget.closest(LINKED_QUOTE_SELECTOR);
    if (!content) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    locateQuotedMessage(content);
  }

  function installStyles() {
    if (document.getElementById('bili-im-plus-styles')) return;
    const style = document.createElement('style');
    style.id = 'bili-im-plus-styles';
    style.textContent = `
      .bili-im-plus-quote-banner {
        box-sizing: border-box;
        margin: 8px 12px 0;
        padding: 8px 10px;
        border-left: 3px solid #00aeec;
        border-radius: 4px;
        background: rgba(0, 174, 236, .08);
        color: #61666d;
        font-size: 13px;
        line-height: 1.45;
      }
      [data-bili-im-plus-quote-host="true"] {
        display: flex !important;
        flex-direction: column !important;
        min-height: 0;
      }
      [data-bili-im-plus-quote-host="true"] > .bili-im-plus-quote-banner {
        flex: 0 0 auto;
        margin: 0 16px 8px;
      }
      [data-bili-im-plus-quote-host="true"] > .brt-root {
        flex: 1 1 auto;
        min-height: 0;
      }
      .bili-im-plus-quote-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 2px;
        color: #00aeec;
        font-size: 12px;
      }
      .bili-im-plus-quote-close {
        border: 0;
        padding: 0 2px;
        background: transparent;
        color: inherit;
        cursor: pointer;
        font-size: 18px;
        line-height: 16px;
      }
      .bili-im-plus-quote-content {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bili-im-plus-notice {
        position: fixed;
        z-index: 2147483647;
        left: 50%;
        top: 18px;
        transform: translateX(-50%);
        max-width: min(380px, calc(100vw - 32px));
        padding: 8px 14px;
        border-radius: 6px;
        background: rgba(24, 25, 28, .9);
        color: #fff;
        font-size: 13px;
        line-height: 1.45;
        text-align: center;
        pointer-events: none;
      }
      .bili-im-plus-structured-quote {
        display: flex !important;
        flex-direction: column;
        gap: 6px;
        width: 100%;
        max-width: 100%;
      }
      .bili-im-plus-message-quote {
        box-sizing: border-box;
        min-width: 0;
        padding: 7px 10px;
        border-left: 3px solid var(--brand_blue, #00aeec);
        border-radius: 6px;
        background: var(--brand_blue_thin, rgba(0, 174, 236, .1));
        color: var(--text3, #6d737a);
        font-size: 12px;
        line-height: 1.45;
      }
      .bili-im-plus-message-quote-label {
        margin-bottom: 2px;
        color: var(--text2, #61666d);
        font-size: 11px;
        font-weight: 600;
      }
      .bili-im-plus-message-quote-text {
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }
      .bili-im-plus-message-reply {
        box-sizing: border-box;
        min-width: 0;
        padding: 10px 12px;
        border: 1px solid var(--line_regular, #e3e5e7);
        border-radius: 3px 9px 9px 9px;
        background: var(--bg1, #fff);
        color: var(--text1, #18191c);
        font-size: 14px;
        line-height: 1.6;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }
      html.bili_dark .bili-im-plus-message-quote {
        background: rgba(0, 174, 236, .14);
        color: var(--text2, #aeb4bd);
      }
      html.bili_dark .bili-im-plus-message-reply {
        background: var(--bg2, #232428);
        color: var(--text1, #e5e7eb);
      }
      ${SELF_MESSAGE_SELECTOR} .bili-im-plus-message-reply {
        border-color: transparent;
        border-radius: 9px 3px 9px 9px;
        background: var(--brand_blue, #00aeec);
        color: #fff;
      }
      html.bili_dark ${SELF_MESSAGE_SELECTOR} .bili-im-plus-message-reply {
        border-color: transparent;
        background: var(--brand_blue, #00aeec);
        color: #fff;
      }
      ${QUOTE_TARGET_SELECTOR} {
        cursor: pointer;
      }
      .bili-im-plus-target-highlight {
        animation: bili-im-plus-target-row-flash 1.8s ease-out;
      }
      @keyframes bili-im-plus-target-row-flash {
        0%, 35% { background-color: rgba(0, 174, 236, .18); }
        100% { background-color: transparent; }
      }
      ${imagePasteStyles}
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function install() {
    installStyles();

    if (quoteEnabled) {
      document.addEventListener('contextmenu', (event) => {
        const message = findMessageElement(event.target);
        state.lastContextMessage = message ? extractMessage(message) : null;
        state.lastContextAt = state.lastContextMessage ? Date.now() : 0;
        state.contextPoint = state.lastContextMessage ? { x: event.clientX, y: event.clientY } : null;
        queueScan();
      }, true);

      document.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest(QUOTE_ACTION_SELECTOR)) return;
        if (event.target instanceof Element && event.target.closest(QUOTE_BANNER_SELECTOR)) return;
        if (event.target instanceof Element && event.target.closest(IMAGE_TRAY_SELECTOR)) return;
        if (event.target instanceof Element && event.target.closest(IMAGE_LIGHTBOX_SELECTOR)) return;
        if (!(event.target instanceof Element) || !event.target.closest(MESSAGE_SELECTOR)) {
          state.lastContextMessage = null;
          state.lastContextAt = 0;
          state.contextPoint = null;
        }
      }, true);

      document.addEventListener('click', locateQuoteOnClick);
      document.addEventListener('keydown', cancelQuoteWithBackspace, true);
      window.addEventListener('hashchange', () => {
        if (state.activeQuote && state.quoteLocation !== location.href) clearQuote();
      });
    }

    document.addEventListener('click', prepareSend, true);
    document.addEventListener('keydown', prepareSendShortcut, true);
    imagePaste.install();

    state.observer = new MutationObserver(queueScan);
    state.observer.observe(document.documentElement, { childList: true, subtree: true });
    queueScan();
  }

  function handlePopup(type, payload) {
    if (type === 'im.stateUpdated') {
      if (payload?.settings) {
        imagePaste.setFeatures({
          image: payload.settings.imImageEnabled,
          videoCard: payload.settings.imVideoCardEnabled,
        });
      }
      if (typeof payload?.bound === 'boolean') {
        const auth = getAuth();
        if (auth) imagePaste.setBindingState(auth.uid, { bound: payload.bound });
      }
      return { ok: true };
    }
    throw new Error('操作不受支持');
  }

  function installPopupListener() {
    if (!chrome.runtime?.onMessage?.addListener) return;
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id || message?.channel !== CHANNEL) return false;
      if (message.type !== 'im.stateUpdated') return false;
      try {
        sendResponse({ ok: true, data: handlePopup(message.type, message.payload) });
      } catch (error) {
        sendResponse({ ok: false, error: error.message });
      }
      return false;
    });
  }

  function start() {
    installPopupListener();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', install, { once: true });
    } else {
      install();
    }
  }

  start();
})();
