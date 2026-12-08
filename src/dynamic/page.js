// The list uses id_str as its Vue key and may omit a DOM attribute for it.
// Only expose the identifier of the requested card to the isolated content script.
document.addEventListener('bili-plus:read-dynamic-id', ({ target }) => {
  if (!(target instanceof Element) || !target.matches('.bili-dyn-list__item > .bili-dyn-item')) return;
  const component = target.__vue__;
  const id = component?.$props?.data?.id_str ?? component?.data?.id_str;
  if (typeof id === 'string' && /^\d+$/.test(id)) {
    target.setAttribute('data-bili-plus-dynamic-id', id);
  }
}, true);
