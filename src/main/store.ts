import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import nodePath from 'node:path'

export interface SavedConnection {
  id: string
  label: string
  host: string
  port: number
  username: string
  /** 加密后的密码（base64），仅在用户勾选"记住密码"时存在 */
  passwordEnc?: string
  passwordPlain?: string
}

function filePath(): string {
  return nodePath.join(app.getPath('userData'), 'connections.json')
}

export function loadConnections(): SavedConnection[] {
  try {
    const raw = fs.readFileSync(filePath(), 'utf-8')
    const data = JSON.parse(raw)
    if (Array.isArray(data)) return data as SavedConnection[]
    return []
  } catch {
    return []
  }
}

export function saveConnections(list: SavedConnection[]): void {
  fs.writeFileSync(filePath(), JSON.stringify(list, null, 2), 'utf-8')
}

export function encryptPassword(plain: string): { passwordEnc?: string; passwordPlain?: string } {
  if (!plain) return {}
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { passwordEnc: safeStorage.encryptString(plain).toString('base64') }
    }
  } catch {
    /* fallthrough */
  }
  return { passwordPlain: plain }
}

export function decryptPassword(c: SavedConnection): string {
  if (c.passwordEnc) {
    try {
      return safeStorage.decryptString(Buffer.from(c.passwordEnc, 'base64'))
    } catch {
      return ''
    }
  }
  return c.passwordPlain ?? ''
}
