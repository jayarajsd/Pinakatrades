import { mount } from 'svelte';
import App from './App.svelte';
import './style.css';

let theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
try {
  const saved = localStorage.getItem('pinaka-theme');
  if (saved === 'dark' || saved === 'light') theme = saved;
} catch { /* Theme switching still works when browser storage is disabled. */ }
document.documentElement.dataset.theme = theme;

mount(App, { target: document.getElementById('app')! });
