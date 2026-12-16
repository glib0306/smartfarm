import React, { FormEvent, ReactElement, ChangeEvent, useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { api, ApiError, setToken } from '../api';
import { APP_TITLES } from '../components/Shell';
import type { AppKey } from '../appTypes';

interface Department { id: number; name: string; level: number }
interface LoginForm { username: string; password: string; full_name: string; department_id: string }
/* eslint-disable @typescript-eslint/no-explicit-any */
type User = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface LoginProps { onLogin: (user: User) => void; app?: AppKey; tagline?: string }

// the sign-in page of one app (app: erp | mes | cps | server); the account is the same in all four
export default function Login({ onLogin, app = 'server', tagline }: LoginProps): ReactElement {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState<LoginForm>({ username: '', password: '', full_name: '', department_id: '' });
  const [deps, setDeps] = useState<Department[]>([]);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const set = (k: keyof LoginForm) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => { if (mode === 'register') api<Department[]>('/auth/departments').then(setDeps).catch(() => {}); }, [mode]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setInfo('');
    try {
      if (mode === 'login') {
        const r = await api<{ token: string; user: User }>('/auth/login', { method: 'POST', body: { username: form.username, password: form.password } });
        setToken(r.token);
        onLogin(r.user);
      } else {
        const r = await api<{ message: string }>('/auth/register', { method: 'POST', body: form });
        setInfo(r.message);
        setMode('login');
      }
    } catch (err) { setError((err as ApiError).message); }
  }

  return (
    <div className="login" style={{ backgroundImage: 'linear-gradient(120deg, rgba(14,40,24,.82), rgba(14,40,24,.35)), url(/images/farm-aerial.jpg?v=20261214)' }}>
      <div className="login-side">
        <div className="logo" aria-hidden="true">❦</div>
        <h1><b>SmartFarm</b> {APP_TITLES[app]}</h1>
        <p>{tagline}</p>
      </div>
      <form onSubmit={submit}>
        <h2>{mode === 'login' ? 'Sign in' : 'Request an account'}</h2>
        <div className="muted small">SmartFarm {APP_TITLES[app]} · the same account works in ERP, MES, CPS and the server console</div>
        <label>Username<TextField type="text" fullWidth value={form.username} onChange={set('username')} autoFocus required /></label>
        <label>Password<TextField type="password" fullWidth value={form.password} onChange={set('password')} required /></label>
        {mode === 'register' && (
          <>
            <label>Full name<TextField type="text" fullWidth value={form.full_name} onChange={set('full_name')} required /></label>
            <label>Department
              <TextField select fullWidth value={form.department_id} onChange={set('department_id')} required SelectProps={{ displayEmpty: true }}>
                <MenuItem value="">Select…</MenuItem>
                {deps.map((d) => <MenuItem key={d.id} value={String(d.id)}>{'— '.repeat(d.level - 1)}{d.name}</MenuItem>)}
              </TextField>
            </label>
          </>
        )}
        {error && <div className="error-text">{error}</div>}
        {info && <div className="info-box">{info}</div>}
        <Button className="btn btn-primary" variant="contained" color="primary" type="submit">{mode === 'login' ? 'Log in' : 'Request account'}</Button>
        <Button className="btn" type="button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Request a new account' : 'Back to login'}
        </Button>
        <div className="small muted">Demo accounts (password 1234): admin, director, rice_div, leader5</div>
      </form>
    </div>
  );
}
