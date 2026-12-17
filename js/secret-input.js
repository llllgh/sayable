import { createIcons, Eye, EyeOff } from 'lucide';
import { $, $$, esc } from './ui.js';

export function secretInputHTML(id, placeholder, extraAttributes = '') {
  return `<div class="secret-field">
    <input type="password" id="${id}" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="${esc(placeholder)}" ${extraAttributes} />
    <button type="button" class="secret-toggle" data-secret-target="${id}" aria-controls="${id}" aria-label="显示 API Key" aria-pressed="false" title="显示 API Key">
      <i data-lucide="eye" aria-hidden="true"></i>
    </button>
  </div>`;
}

export function bindSecretVisibility(root = document) {
  const renderIcons = () => createIcons({
    icons: { Eye, EyeOff },
    attrs: { 'aria-hidden': 'true' },
  });

  $$('[data-secret-target]', root).forEach((button) => {
    button.addEventListener('click', () => {
      const input = $(`#${button.dataset.secretTarget}`, root);
      const revealed = input.type === 'password';
      input.type = revealed ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(revealed));
      button.setAttribute('aria-label', revealed ? '隐藏 API Key' : '显示 API Key');
      button.title = revealed ? '隐藏 API Key' : '显示 API Key';
      button.innerHTML = `<i data-lucide="${revealed ? 'eye-off' : 'eye'}" aria-hidden="true"></i>`;
      renderIcons();
      input.focus({ preventScroll: true });
    });
  });
  renderIcons();
}
