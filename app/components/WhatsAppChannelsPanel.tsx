import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2, CirclePause, CirclePlay, Plus, Radio, RefreshCw,
  KeyRound, Pencil, ShieldCheck, Smartphone, Trash2, XCircle,
} from 'lucide-react'
import { api } from '../lib/api'
import { isTrustedFacebookOrigin } from '../lib/facebook-origin'
import { Button, Card, Modal, PageError, Spinner, inputClass } from './ui'

type ConnectionMode = 'cloud_api_exclusive' | 'coexistence'
type Channel = {
  id: string
  wabaId: string
  phoneNumberId: string
  displayPhoneNumber: string | null
  displayName: string | null
  connectionMode: ConnectionMode
  isDefault: boolean
  status: 'active' | 'paused' | 'disconnected' | 'error'
  historySyncStatus: 'not_applicable' | 'pending' | 'syncing' | 'complete' | 'failed'
  contactSyncStatus: 'not_applicable' | 'pending' | 'syncing' | 'complete' | 'failed'
  lastError: string | null
  credentialsConfigured: boolean
  billingTimezone: string | null
  tokenExpiresAt: string | null
  authorizationStatus: 'pending' | 'active' | 'expired' | 'revoked' | 'error'
  qualityRating: string | null
  messagingLimit: string | null
  throughput: number | null
  callbackVerifiedAt: string | null
  subscriptionStatus: string
}
type ChannelList = { channels: Channel[] }
type ChannelResult = { channel: Channel }
type ProbeResult = {
  ok: boolean
  error: string | null
  health: {
    phoneStatus: string | null; qualityRating: string | null
    messagingLimit: string | number | null; throughputLevel: string; throughputMps: number | null
  } | null
}
type EmbeddedConfig = {
  enabled: boolean
  appId?: string
  configId?: string
  graphVersion?: string
  reason: string | null
}
type PricingStatus = {
  items: Array<{
    channelId: string
    available: boolean
    billingTimezone: string | null
    month?: string
    servicePricingModel?: 'per_message'
    effective?: boolean
    reason?: string
    note?: string
  }>
}

declare global {
  interface Window {
    FB?: {
      init(options: { appId: string; cookie: boolean; xfbml: boolean; version: string }): void
      login(
        callback: (response: { authResponse?: { code?: string }; status?: string }) => void,
        options: Record<string, unknown>,
      ): void
    }
  }
}

let facebookSdkPromise: Promise<void> | null = null

function loadFacebookSdk(config: Required<Pick<EmbeddedConfig, 'appId' | 'graphVersion'>>): Promise<void> {
  if (window.FB) {
    window.FB.init({ appId: config.appId, cookie: true, xfbml: false, version: config.graphVersion })
    return Promise.resolve()
  }
  if (!facebookSdkPromise) {
    facebookSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://connect.facebook.net/pt_BR/sdk.js'
      script.async = true
      script.defer = true
      script.onload = () => resolve()
      script.onerror = () => reject(new Error('Nao foi possivel carregar o login seguro da Meta.'))
      document.head.appendChild(script)
    })
  }
  return facebookSdkPromise.then(() => {
    if (!window.FB) throw new Error('A Meta nao disponibilizou o Embedded Signup.')
    window.FB.init({ appId: config.appId, cookie: true, xfbml: false, version: config.graphVersion })
  })
}

async function launchEmbeddedSignup(config: EmbeddedConfig, mode: ConnectionMode, target?: Channel) {
  if (!config.enabled || !config.appId || !config.configId || !config.graphVersion)
    throw new Error(config.reason || 'Embedded Signup indisponivel.')
  await loadFacebookSdk({ appId: config.appId, graphVersion: config.graphVersion })
  const session = new Promise<{ wabaId: string; phoneNumberId?: string }>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      window.removeEventListener('message', listener)
      reject(new Error('A Meta nao confirmou a conta escolhida. Tente novamente.'))
    }, 300_000)
    function listener(event: MessageEvent) {
      if (!isTrustedFacebookOrigin(event.origin)) return
      let message = event.data
      if (typeof message === 'string') {
        try { message = JSON.parse(message) } catch { return }
      }
      if (!message || message.type !== 'WA_EMBEDDED_SIGNUP') return
      if (message.event === 'CANCEL' || message.event === 'ERROR') {
        window.clearTimeout(timeout)
        window.removeEventListener('message', listener)
        reject(new Error('O onboarding da Meta foi cancelado ou nao foi concluido.'))
        return
      }
      if (!['FINISH', 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'].includes(message.event)) return
      const wabaId = String(message.data?.waba_id ?? '')
      const phoneNumberId = String(message.data?.phone_number_id ?? '') || undefined
      if (!/^\d{5,32}$/.test(wabaId)) return
      window.clearTimeout(timeout)
      window.removeEventListener('message', listener)
      resolve({ wabaId, phoneNumberId })
    }
    window.addEventListener('message', listener)
  })
  const authorization = new Promise<string>((resolve, reject) => {
    window.FB!.login((response) => {
      const code = response.authResponse?.code
      if (code) resolve(code)
      else reject(new Error('A Meta nao devolveu a autorizacao do aplicativo.'))
    }, {
      config_id: config.configId,
      response_type: 'code',
      override_default_response_type: true,
      extras: {
        setup: {},
        ...(mode === 'coexistence' && { featureType: 'whatsapp_business_app_onboarding' }),
        sessionInfoVersion: '3',
      },
    })
  })
  const [code, account] = await Promise.all([authorization, session])
  if (target) {
    if (account.wabaId !== target.wabaId || (account.phoneNumberId && account.phoneNumberId !== target.phoneNumberId))
      throw new Error('A autorizacao da Meta nao corresponde ao canal escolhido para reconexao.')
    return {
      code,
      wabaId: target.wabaId,
      phoneNumberId: target.phoneNumberId,
      reconnectChannelId: target.id,
      connectionMode: mode,
    }
  }
  return { code, ...account, connectionMode: mode }
}

const emptyForm = {
  wabaId: '', phoneNumberId: '', displayPhoneNumber: '', displayName: '',
  connectionMode: 'cloud_api_exclusive' as ConnectionMode,
  token: '', appId: '', appSecret: '', verifyToken: '', graphVersion: 'v25.0',
}

function modeLabel(mode: ConnectionMode) {
  return mode === 'coexistence' ? 'Coexistência' : 'Cloud API'
}

function statusLabel(status: Channel['status']) {
  return ({ active: 'Ativo', paused: 'Pausado', disconnected: 'Desconectado', error: 'Com erro' })[status]
}

function syncLabel(status: Channel['historySyncStatus']) {
  return ({
    not_applicable: 'não solicitado', pending: 'aguardando', syncing: 'sincronizando',
    complete: 'concluído', failed: 'indisponível',
  })[status]
}

function tokenValidity(expiresAt: string | null) {
  if (!expiresAt) return null
  const timestamp = Date.parse(expiresAt)
  if (!Number.isFinite(timestamp)) return null
  const days = Math.ceil((timestamp - Date.now()) / 86_400_000)
  if (days <= 0) return { warning: true, text: 'Credencial expirada · reconecte o canal' }
  if (days <= 7) return { warning: true, text: `Credencial expira em ${days} dia${days === 1 ? '' : 's'} · reconecte antes disso` }
  return { warning: false, text: `Credencial válida até ${new Intl.DateTimeFormat('pt-BR').format(new Date(timestamp))}` }
}

export function WhatsAppChannelsPanel() {
  const qc = useQueryClient()
  const channels = useQuery({
    queryKey: ['whatsapp-channels'],
    queryFn: () => api<ChannelList>('/api/whatsapp-channels'),
  })
  const embedded = useQuery({
    queryKey: ['whatsapp-channels', 'embedded-signup'],
    queryFn: () => api<EmbeddedConfig>('/api/whatsapp-channels/embedded-signup/config'),
  })
  const pricing = useQuery({
    queryKey: ['pricing', 'channels', 'status'],
    queryFn: () => api<PricingStatus>('/api/pricing/channels/status'),
  })
  const [showAdd, setShowAdd] = useState(false)
  const [showEmbeddedConfig, setShowEmbeddedConfig] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [embeddedForm, setEmbeddedForm] = useState({
    appId: '', configId: '', appSecret: '', verifyToken: '', graphVersion: 'v26.0',
    reuseExistingCredentials: false,
  })
  const [notice, setNotice] = useState('')
  const [probe, setProbe] = useState<Record<string, ProbeResult>>({})
  const [embeddedMode, setEmbeddedMode] = useState<ConnectionMode>('coexistence')
  const [timezoneChannel, setTimezoneChannel] = useState<Channel | null>(null)
  const [timezone, setTimezone] = useState('America/Sao_Paulo')
  const [editChannel, setEditChannel] = useState<Channel | null>(null)
  const [renewChannel, setRenewChannel] = useState<Channel | null>(null)
  const [renewToken, setRenewToken] = useState('')
  const [renewAppId, setRenewAppId] = useState('')
  const [renewAppSecret, setRenewAppSecret] = useState('')
  const [editForm, setEditForm] = useState({
    displayName: '', displayPhoneNumber: '',
  })
  const [channelSearch, setChannelSearch] = useState('')
  const [channelWaba, setChannelWaba] = useState('all')
  const [channelMode, setChannelMode] = useState<'all' | ConnectionMode>('all')
  const [channelStatus, setChannelStatus] = useState<'all' | Channel['status']>('all')
  const existingWaba = useMemo(
    () => channels.data?.channels.some((channel) => channel.wabaId === form.wabaId.trim()) ?? false,
    [channels.data?.channels, form.wabaId],
  )
  const wabaOptions = useMemo(
    () => [...new Set((channels.data?.channels ?? []).map((channel) => channel.wabaId))].sort(),
    [channels.data?.channels],
  )
  const filteredChannels = useMemo(() => {
    const search = channelSearch.trim().toLocaleLowerCase('pt-BR')
    return (channels.data?.channels ?? []).filter((channel) => {
      const searchable = [
        channel.displayName, channel.displayPhoneNumber, channel.phoneNumberId, channel.wabaId,
      ].filter(Boolean).join(' ').toLocaleLowerCase('pt-BR')
      return (!search || searchable.includes(search)) &&
        (channelWaba === 'all' || channel.wabaId === channelWaba) &&
        (channelMode === 'all' || channel.connectionMode === channelMode) &&
        (channelStatus === 'all' || channel.status === channelStatus)
    })
  }, [channels.data?.channels, channelMode, channelSearch, channelStatus, channelWaba])
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['whatsapp-channels'] })
    qc.invalidateQueries({ queryKey: ['pricing', 'channels', 'status'] })
  }

  const create = useMutation({
    mutationFn: () => api<ChannelResult>('/api/whatsapp-channels', {
      method: 'POST',
      body: JSON.stringify({
        wabaId: form.wabaId,
        phoneNumberId: form.phoneNumberId,
        displayPhoneNumber: form.displayPhoneNumber || null,
        displayName: form.displayName || null,
        connectionMode: form.connectionMode,
        ...(!existingWaba && { credentials: {
          token: form.token, appId: form.appId, appSecret: form.appSecret,
          verifyToken: form.verifyToken, graphVersion: form.graphVersion,
        } }),
      }),
    }),
    onSuccess: () => {
      setForm(emptyForm)
      setShowAdd(false)
      setNotice('Canal adicionado. Teste a conexão antes de utilizá-lo em campanhas.')
      refresh()
    },
  })
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      api<ChannelResult>(`/api/whatsapp-channels/${encodeURIComponent(id)}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: () => refresh(),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/whatsapp-channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setNotice('Canal removido da operação. O histórico foi preservado.')
      refresh()
    },
  })
  const test = useMutation({
    mutationFn: (id: string) => api<ProbeResult>(`/api/whatsapp-channels/${encodeURIComponent(id)}/test`, { method: 'POST' }),
    onSuccess: (result, id) => {
      setProbe((current) => ({ ...current, [id]: result }))
      refresh()
    },
    onError: (error, id) => setProbe((current) => ({
      ...current, [id]: { ok: false, error: error.message, health: null },
    })),
  })
  const renewManualToken = useMutation({
    mutationFn: ({ id, token, appId, appSecret }: { id: string; token: string; appId?: string; appSecret?: string }) =>
      api<ChannelResult>(`/api/whatsapp-channels/${encodeURIComponent(id)}/manual-token`, {
        method: 'PUT', body: JSON.stringify({ token, ...(appId && appSecret ? { appId, appSecret } : {}) }),
      }),
    onSuccess: () => {
      setRenewToken('')
      setRenewAppId('')
      setRenewAppSecret('')
      setRenewChannel(null)
      setNotice('Token renovado, identidade preservada e callbacks conferidos. Teste o canal agora.')
      refresh()
    },
  })
  const connectMeta = useMutation({
    mutationFn: async ({ mode, target }: { mode: ConnectionMode; target?: Channel }) => {
      const result = await launchEmbeddedSignup(embedded.data!, mode, target)
      return api<{ channels: Channel[] }>('/api/whatsapp-channels/embedded-signup/complete', {
        method: 'POST', body: JSON.stringify(result),
      })
    },
    onSuccess: (result) => {
      setNotice(`${result.channels.length} canal(is) conectado(s) pela Meta.`)
      refresh()
    },
  })
  const saveEmbeddedConfig = useMutation({
    mutationFn: () => api<EmbeddedConfig>('/api/whatsapp-channels/embedded-signup/config', {
      method: 'PUT', body: JSON.stringify(embeddedForm.reuseExistingCredentials ? {
        appId: embeddedForm.appId,
        configId: embeddedForm.configId,
        graphVersion: embeddedForm.graphVersion,
        reuseExistingCredentials: true,
      } : embeddedForm),
    }),
    onSuccess: (config) => {
      qc.setQueryData(['whatsapp-channels', 'embedded-signup'], config)
      setEmbeddedForm({
        appId: config.appId || '', configId: config.configId || '',
        appSecret: '', verifyToken: '', graphVersion: config.graphVersion || 'v26.0',
        reuseExistingCredentials: false,
      })
      setShowEmbeddedConfig(false)
      setNotice('Aplicativo Meta protegido no cofre. Agora voce pode conectar os numeros.')
    },
  })

  return (
    <Card className="channels-panel p-5 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-primary-500/10 p-2.5 text-primary-300"><Smartphone size={20} /></span>
          <div>
            <h2 className="text-base font-semibold">Canais WhatsApp</h2>
            <p className="mt-1 text-sm text-zinc-500">
              Cada número mantém remetente, credencial e modo de conexão próprios.
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:items-end">
          <div className="grid w-full gap-2 sm:w-auto sm:grid-cols-2 xl:flex xl:flex-wrap xl:justify-end">
            <select
              aria-label="Modo da nova conexao Meta"
              className={inputClass}
              value={embeddedMode}
              onChange={(event) => setEmbeddedMode(event.target.value as ConnectionMode)}
            >
              <option value="coexistence">Coexistencia</option>
              <option value="cloud_api_exclusive">Cloud API</option>
            </select>
            <Button
              loading={connectMeta.isPending}
              disabled={!embedded.data?.enabled}
              title={embedded.data?.enabled ? 'Abrir onboarding oficial da Meta' : embedded.data?.reason || undefined}
              onClick={() => { setNotice(''); connectMeta.mutate({ mode: embeddedMode }) }}
            >
              <ShieldCheck size={16} /> Conectar com a Meta
            </Button>
            <Button variant="secondary" onClick={() => {
              setEmbeddedForm((current) => ({
                ...current,
                appId: embedded.data?.appId || current.appId,
                configId: embedded.data?.configId || current.configId,
                graphVersion: embedded.data?.graphVersion || current.graphVersion,
              }))
              setShowEmbeddedConfig(true)
            }}>
              Configurar app Meta
            </Button>
            <Button variant="secondary" onClick={() => { setNotice(''); setShowAdd(true) }}><Plus size={16} /> Adicionar manualmente</Button>
          </div>
          {!embedded.isPending && !embedded.data?.enabled && (
            <p className="max-w-md text-right text-xs text-zinc-500">{embedded.data?.reason}</p>
          )}
        </div>
      </div>

      {channels.error && <div className="mt-5"><PageError message={channels.error.message} onRetry={() => channels.refetch()} /></div>}
      {channels.isPending && <div className="mt-6 flex items-center gap-2 text-sm text-zinc-500"><Spinner /> Carregando canais…</div>}
      {(channels.data?.channels.length ?? 0) > 1 && (
        <div className="mt-6 grid gap-3 rounded-2xl border border-white/[0.08] bg-black/15 p-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="text-xs text-zinc-400">Buscar número ou nome
            <input
              type="search"
              className={`mt-2 ${inputClass}`}
              value={channelSearch}
              onChange={(event) => setChannelSearch(event.target.value)}
              placeholder="Nome, telefone, Phone ID ou WABA"
            />
          </label>
          <label className="text-xs text-zinc-400">WABA
            <select aria-label="Filtrar por WABA" className={`mt-2 ${inputClass}`} value={channelWaba} onChange={(event) => setChannelWaba(event.target.value)}>
              <option value="all">Todas as WABAs</option>
              {wabaOptions.map((wabaId) => <option key={wabaId} value={wabaId}>{wabaId}</option>)}
            </select>
          </label>
          <label className="text-xs text-zinc-400">Modo
            <select aria-label="Filtrar por modo" className={`mt-2 ${inputClass}`} value={channelMode} onChange={(event) => setChannelMode(event.target.value as typeof channelMode)}>
              <option value="all">Todos os modos</option>
              <option value="cloud_api_exclusive">Cloud API</option>
              <option value="coexistence">Coexistência</option>
            </select>
          </label>
          <label className="text-xs text-zinc-400">Estado
            <select aria-label="Filtrar por estado" className={`mt-2 ${inputClass}`} value={channelStatus} onChange={(event) => setChannelStatus(event.target.value as typeof channelStatus)}>
              <option value="all">Todos os estados</option>
              <option value="active">Ativo</option>
              <option value="paused">Pausado</option>
              <option value="disconnected">Desconectado</option>
              <option value="error">Com erro</option>
            </select>
          </label>
        </div>
      )}
      <div className="mt-6 space-y-3">
        {filteredChannels.map((channel) => {
          const active = channel.status === 'active' && channel.authorizationStatus === 'active'
          const result = probe[channel.id]
          const pricingStatus = pricing.data?.items.find((item) => item.channelId === channel.id)
          const tokenStatus = tokenValidity(channel.tokenExpiresAt)
          return (
            <section key={channel.id} className="channel-row rounded-2xl border border-white/[0.08] bg-black/15 p-4" aria-label={channel.displayName || channel.displayPhoneNumber || channel.phoneNumberId}>
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium text-zinc-100">{channel.displayName || channel.displayPhoneNumber || `Número ${channel.phoneNumberId}`}</h3>
                    {channel.isDefault && <span className="rounded-full bg-primary-500/10 px-2 py-1 text-[11px] font-medium text-primary-300">Padrão</span>}
                    <span className={`rounded-full px-2 py-1 text-[11px] font-medium ${active ? 'bg-primary-500/10 text-primary-300' : 'bg-amber-500/10 text-amber-300'}`}>
                      {channel.authorizationStatus === 'expired' ? 'Autorização expirada' : statusLabel(channel.status)}
                    </span>
                  </div>
                  <p className="mt-2 break-all text-xs text-zinc-500">{channel.displayPhoneNumber || 'Número não informado'} · Phone ID {channel.phoneNumberId}</p>
                  <p className="mt-1 break-all text-xs text-zinc-500">WABA {channel.wabaId} · {modeLabel(channel.connectionMode)}</p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Fuso da cobrança: {channel.billingTimezone || 'não confirmado'}
                    {' · '}
                    <button className="text-primary-300 hover:underline" onClick={() => {
                      setTimezone(channel.billingTimezone || 'America/Sao_Paulo')
                      setTimezoneChannel(channel)
                    }}>alterar</button>
                  </p>
                  {pricingStatus && (
                    <p className={`mt-1 text-xs ${pricingStatus.available ? 'text-zinc-500' : 'text-amber-300'}`}>
                      {pricingStatus.available
                        ? pricingStatus.effective
                          ? `Service ${pricingStatus.month}: cobrança por mensagem entregue em vigor`
                          : 'Cobrança por mensagem Service preparada para vigorar em 01/10/2026'
                        : pricingStatus.reason}
                    </p>
                  )}
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-zinc-500">
                    <ShieldCheck size={13} /> {channel.credentialsConfigured ? 'Credencial protegida no cofre' : 'Credencial ainda não configurada'}
                  </p>
                  {tokenStatus && (
                    <p className={`mt-1 text-xs ${tokenStatus.warning ? 'text-amber-300' : 'text-zinc-500'}`}>
                      {tokenStatus.text}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-zinc-500">
                    Qualidade: {channel.qualityRating || 'não consultada'} · Limite: {channel.messagingLimit || 'não consultado'} · Throughput: {channel.throughput ? `até ${channel.throughput} msg/s` : 'não consultado'}
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Webhook: {channel.subscriptionStatus === 'subscribed' ? 'inscrito' : 'não confirmado'}{channel.callbackVerifiedAt ? ' · callback verificado' : ''}
                  </p>
                  {channel.connectionMode === 'coexistence' && (
                    <div className="mt-3 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2 text-xs text-zinc-400">
                      <p>Histórico: {syncLabel(channel.historySyncStatus)} · Contatos: {syncLabel(channel.contactSyncStatus)}</p>
                      <p className="mt-1">
                        O compartilhamento de histórico depende do consentimento no WhatsApp Business App. Se ele for recusado, mensagens novas continuam funcionando e seguem a cobrança normal da Meta.
                      </p>
                      {channel.historySyncStatus === 'failed' && channel.lastError && (
                        <p className="mt-1 text-amber-300">{channel.lastError}</p>
                      )}
                    </div>
                  )}
                  {result && (
                    <p role="status" className={`mt-3 flex items-start gap-2 text-sm ${result.ok ? 'text-primary-300' : 'text-red-300'}`}>
                      {result.ok ? <CheckCircle2 className="mt-0.5 shrink-0" size={15} /> : <XCircle className="mt-0.5 shrink-0" size={15} />}
                      {result.ok
                        ? `Conexão válida${result.health?.phoneStatus ? ` · ${result.health.phoneStatus}` : ''}${result.health?.qualityRating ? ` · qualidade ${result.health.qualityRating}` : ''}`
                        : result.error || 'A Meta não confirmou este canal.'}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => {
                    setEditForm({
                      displayName: channel.displayName || '',
                      displayPhoneNumber: channel.displayPhoneNumber || '',
                    })
                    setEditChannel(channel)
                  }}>
                    <Pencil size={15} /> Editar
                  </Button>
                  <Button variant="secondary" loading={test.isPending && test.variables === channel.id} onClick={() => test.mutate(channel.id)}>
                    <RefreshCw size={15} /> Testar
                  </Button>
                  {channel.connectionMode === 'cloud_api_exclusive' && (
                    <Button variant="secondary" onClick={() => {
                      setRenewToken('')
                      setRenewChannel(channel)
                    }}>
                      <KeyRound size={15} /> Renovar token
                    </Button>
                  )}
                  <select
                    aria-label={`Modo autorizado de ${channel.displayName || channel.displayPhoneNumber || channel.phoneNumberId}`}
                    className={inputClass}
                    value={channel.connectionMode}
                    disabled={!embedded.data?.enabled || connectMeta.isPending}
                    title="Alterar o modo exige nova autorizacao oficial da Meta"
                    onChange={(event) => {
                      const mode = event.target.value as ConnectionMode
                      if (mode !== channel.connectionMode) {
                        setNotice('')
                        connectMeta.mutate({ mode, target: channel })
                      }
                    }}
                  >
                    <option value="cloud_api_exclusive">Cloud API</option>
                    <option value="coexistence">Coexistência</option>
                  </select>
                  <Button
                    variant="secondary"
                    loading={connectMeta.isPending && connectMeta.variables?.target?.id === channel.id}
                    disabled={!embedded.data?.enabled}
                    onClick={() => { setNotice(''); connectMeta.mutate({ mode: channel.connectionMode, target: channel }) }}
                  >
                    <RefreshCw size={15} /> Reconectar
                  </Button>
                  {!channel.isDefault && (
                    <Button variant="secondary" onClick={() => update.mutate({ id: channel.id, body: { isDefault: true } })}>
                      <Radio size={15} /> Tornar padrão
                    </Button>
                  )}
                  {channel.authorizationStatus === 'active' && (channel.status === 'active' || channel.status === 'paused') && (
                    <Button variant="secondary" onClick={() => update.mutate({ id: channel.id, body: { status: active ? 'paused' : 'active' } })}>
                      {active ? <CirclePause size={15} /> : <CirclePlay size={15} />}{active ? 'Pausar' : 'Retomar'}
                    </Button>
                  )}
                  {!channel.isDefault && (
                    <Button variant="danger" loading={remove.isPending && remove.variables === channel.id} onClick={() => {
                      if (window.confirm('Remover este canal da operação? O histórico será preservado.')) remove.mutate(channel.id)
                    }}>
                      <Trash2 size={15} /> Remover
                    </Button>
                  )}
                </div>
              </div>
            </section>
          )
        })}
        {channels.data?.channels.length === 0 && (
          <p className="rounded-2xl border border-dashed border-white/10 p-6 text-center text-sm text-zinc-500">Nenhum canal configurado.</p>
        )}
        {(channels.data?.channels.length ?? 0) > 0 && filteredChannels.length === 0 && (
          <p className="rounded-2xl border border-dashed border-white/10 p-6 text-center text-sm text-zinc-500">Nenhum canal corresponde aos filtros.</p>
        )}
      </div>
      {(notice || update.error || remove.error || connectMeta.error) && (
        <p role="status" className={`mt-4 text-sm ${update.error || remove.error || connectMeta.error ? 'text-red-300' : 'text-primary-300'}`}>
          {update.error?.message || remove.error?.message || connectMeta.error?.message || notice}
        </p>
      )}

      {timezoneChannel && (
        <Modal titleId="billing-timezone-title" onClose={() => !update.isPending && setTimezoneChannel(null)} closeDisabled={update.isPending} showCloseButton panelClassName="max-w-lg">
          <h2 id="billing-timezone-title" className="text-xl font-semibold tracking-tight">Fuso de cobrança da WABA</h2>
          <p className="mt-2 text-sm text-zinc-500">Use o fuso configurado na conta da Meta. Ele define as fronteiras mensais dos relatórios e tiers de cobrança.</p>
          <label className="mt-6 block text-sm text-zinc-200">Fuso IANA
            <input className={`mt-2 ${inputClass}`} value={timezone} onChange={(event) => setTimezone(event.target.value)} placeholder="America/Sao_Paulo" />
          </label>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTimezoneChannel(null)} disabled={update.isPending}>Cancelar</Button>
            <Button loading={update.isPending} onClick={() => update.mutate(
              { id: timezoneChannel.id, body: { billingTimezone: timezone } },
              { onSuccess: () => setTimezoneChannel(null) },
            )}>Salvar fuso</Button>
          </div>
        </Modal>
      )}

      {editChannel && (
        <Modal titleId="edit-whatsapp-channel-title" onClose={() => !update.isPending && setEditChannel(null)} closeDisabled={update.isPending} showCloseButton panelClassName="max-w-lg">
          <h2 id="edit-whatsapp-channel-title" className="text-xl font-semibold tracking-tight">Editar canal WhatsApp</h2>
          <p className="mt-2 text-sm text-zinc-500">A identidade técnica do número e da WABA não é alterada aqui.</p>
          <div className="mt-6 grid gap-4">
            <label className="text-sm text-zinc-200">Nome do canal
              <input className={`mt-2 ${inputClass}`} value={editForm.displayName} onChange={(event) => setEditForm({ ...editForm, displayName: event.target.value })} />
            </label>
            <label className="text-sm text-zinc-200">Número visível
              <input className={`mt-2 ${inputClass}`} value={editForm.displayPhoneNumber} onChange={(event) => setEditForm({ ...editForm, displayPhoneNumber: event.target.value })} />
            </label>
            <p className="rounded-xl border border-white/[0.08] bg-black/20 p-3 text-xs text-zinc-400">
              Modo atual: {modeLabel(editChannel.connectionMode)}. Para alterá-lo, use o seletor do canal e conclua uma nova autorização da Meta.
            </p>
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditChannel(null)} disabled={update.isPending}>Cancelar</Button>
            <Button loading={update.isPending} onClick={() => update.mutate({
              id: editChannel.id,
              body: {
                displayName: editForm.displayName || null,
                displayPhoneNumber: editForm.displayPhoneNumber || null,
              },
            }, { onSuccess: () => setEditChannel(null) })}>Salvar alterações</Button>
          </div>
        </Modal>
      )}

      {renewChannel && (
        <Modal titleId="renew-whatsapp-token-title" onClose={() => !renewManualToken.isPending && setRenewChannel(null)} closeDisabled={renewManualToken.isPending} showCloseButton panelClassName="max-w-lg">
          <h2 id="renew-whatsapp-token-title" className="text-xl font-semibold tracking-tight">Renovar token da Cloud API</h2>
          <p className="mt-2 text-sm text-zinc-500">
            O SmartZap confirma o token na WABA {renewChannel.wabaId}, preserva Phone ID e Verify Token e reaplica os callbacks desta instalação.
          </p>
          <label className="mt-6 block text-sm text-zinc-200">Novo token de acesso
            <input
              type="password"
              autoComplete="new-password"
              className={`mt-2 ${inputClass}`}
              value={renewToken}
              onChange={(event) => setRenewToken(event.target.value)}
            />
          </label>
          <details className="mt-4 rounded-xl border border-white/10 p-4">
            <summary className="cursor-pointer text-sm text-zinc-300">Corrigir também o aplicativo emissor</summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="text-sm text-zinc-200">App ID
                <input inputMode="numeric" className={`mt-2 ${inputClass}`} value={renewAppId} onChange={(event) => setRenewAppId(event.target.value)} />
              </label>
              <label className="text-sm text-zinc-200">App Secret
                <input type="password" autoComplete="new-password" className={`mt-2 ${inputClass}`} value={renewAppSecret} onChange={(event) => setRenewAppSecret(event.target.value)} />
              </label>
            </div>
            <p className="mt-3 text-xs text-zinc-500">Use somente quando o token foi emitido por outro app. O SmartZap valida a correspondência antes de substituir a identidade guardada.</p>
          </details>
          <p className="mt-3 text-xs text-zinc-500">O token é cifrado no cofre e nunca volta para o navegador.</p>
          {renewManualToken.error && <p className="mt-4 text-sm text-red-300">{renewManualToken.error.message}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRenewChannel(null)} disabled={renewManualToken.isPending}>Cancelar</Button>
            <Button
              loading={renewManualToken.isPending}
              disabled={renewToken.trim().length < 20 || Boolean(renewAppId.trim()) !== Boolean(renewAppSecret.trim())}
              onClick={() => renewManualToken.mutate({
                id: renewChannel.id,
                token: renewToken,
                appId: renewAppId.trim() || undefined,
                appSecret: renewAppSecret.trim() || undefined,
              })}
            >Validar e renovar</Button>
          </div>
        </Modal>
      )}

      {showAdd && (
        <Modal titleId="add-whatsapp-channel-title" onClose={() => !create.isPending && setShowAdd(false)} closeDisabled={create.isPending} showCloseButton panelClassName="max-w-2xl">
          <h2 id="add-whatsapp-channel-title" className="text-xl font-semibold tracking-tight">Adicionar canal WhatsApp</h2>
          <p className="mt-2 text-sm text-zinc-500">Cadastre o número e escolha como ele será conectado nesta instalação.</p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-zinc-200">Nome do canal<input className={`mt-2 ${inputClass}`} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="Ex.: Atendimento" /></label>
            <label className="text-sm text-zinc-200">Número visível<input className={`mt-2 ${inputClass}`} value={form.displayPhoneNumber} onChange={(e) => setForm({ ...form, displayPhoneNumber: e.target.value })} placeholder="+55 11 99999-9999" /></label>
            <label className="text-sm text-zinc-200">WABA ID<input required inputMode="numeric" className={`mt-2 ${inputClass}`} value={form.wabaId} onChange={(e) => setForm({ ...form, wabaId: e.target.value })} /></label>
            <label className="text-sm text-zinc-200">Phone Number ID<input required inputMode="numeric" className={`mt-2 ${inputClass}`} value={form.phoneNumberId} onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value })} /></label>
            <div className="text-sm text-zinc-200 sm:col-span-2">
              <p>Modo de conexão</p>
              <p className="mt-2 rounded-xl border border-white/[0.08] bg-black/20 p-3 text-xs text-zinc-400">
                Cadastro manual: Cloud API exclusiva. Para manter o WhatsApp Business App no mesmo número, feche esta janela e use <strong className="text-zinc-200">Conectar com a Meta</strong> no modo Coexistência.
              </p>
            </div>
          </div>
          {existingWaba ? (
            <p className="mt-5 rounded-xl border border-primary-500/20 bg-primary-500/5 p-3 text-sm text-primary-200">Esta WABA já existe. O novo número usará a credencial cifrada dela.</p>
          ) : (
            <fieldset className="mt-5 grid gap-4 rounded-2xl border border-white/[0.08] p-4 sm:grid-cols-2">
              <legend className="px-2 text-sm font-medium text-zinc-200">Credencial da nova WABA</legend>
              <label className="text-sm text-zinc-200 sm:col-span-2">Token de acesso<input type="password" autoComplete="new-password" className={`mt-2 ${inputClass}`} value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} /></label>
              <label className="text-sm text-zinc-200">App ID<input inputMode="numeric" className={`mt-2 ${inputClass}`} value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} /></label>
              <label className="text-sm text-zinc-200">Graph API<input className={`mt-2 ${inputClass}`} value={form.graphVersion} onChange={(e) => setForm({ ...form, graphVersion: e.target.value })} /></label>
              <label className="text-sm text-zinc-200">App Secret<input type="password" autoComplete="new-password" className={`mt-2 ${inputClass}`} value={form.appSecret} onChange={(e) => setForm({ ...form, appSecret: e.target.value })} /></label>
              <label className="text-sm text-zinc-200">Verify Token<input type="password" autoComplete="new-password" className={`mt-2 ${inputClass}`} value={form.verifyToken} onChange={(e) => setForm({ ...form, verifyToken: e.target.value })} /></label>
              <p className="text-xs text-zinc-500 sm:col-span-2">Os segredos são cifrados antes de serem gravados e nunca voltam para o navegador.</p>
            </fieldset>
          )}
          {create.error && <p className="mt-4 text-sm text-red-300">{create.error.message}</p>}
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={create.isPending} onClick={() => setShowAdd(false)}>Cancelar</Button>
            <Button loading={create.isPending} disabled={!form.wabaId.trim() || !form.phoneNumberId.trim() || (!existingWaba && (!form.token.trim() || !form.appId.trim() || !form.appSecret.trim() || !form.verifyToken.trim()))} onClick={() => create.mutate()}>Adicionar canal</Button>
          </div>
        </Modal>
      )}

      {showEmbeddedConfig && (
        <Modal titleId="embedded-app-config-title" onClose={() => !saveEmbeddedConfig.isPending && setShowEmbeddedConfig(false)} closeDisabled={saveEmbeddedConfig.isPending} showCloseButton panelClassName="max-w-2xl">
          <h2 id="embedded-app-config-title" className="text-xl font-semibold tracking-tight">Aplicativo Meta desta instalacao</h2>
          <p className="mt-2 text-sm text-zinc-500">Use os dados do app criado para o SmartZap. Os segredos ficam cifrados neste Worker e nunca voltam para o navegador.</p>
          <label className="mt-5 flex items-start gap-3 rounded-xl border border-white/[0.08] p-4 text-sm text-zinc-200">
            <input type="checkbox" className="mt-0.5" checked={embeddedForm.reuseExistingCredentials} onChange={(event) => setEmbeddedForm({ ...embeddedForm, reuseExistingCredentials: event.target.checked })} />
            <span>Reutilizar App Secret e Verify Token já protegidos nesta instalação</span>
          </label>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-zinc-200">App ID<input required inputMode="numeric" className={`mt-2 ${inputClass}`} value={embeddedForm.appId} onChange={(event) => setEmbeddedForm({ ...embeddedForm, appId: event.target.value })} /></label>
            <label className="text-sm text-zinc-200">Configuration ID<input required inputMode="numeric" className={`mt-2 ${inputClass}`} value={embeddedForm.configId} onChange={(event) => setEmbeddedForm({ ...embeddedForm, configId: event.target.value })} /></label>
            {!embeddedForm.reuseExistingCredentials && <label className="text-sm text-zinc-200">App Secret<input required type="password" autoComplete="new-password" className={`mt-2 ${inputClass}`} value={embeddedForm.appSecret} onChange={(event) => setEmbeddedForm({ ...embeddedForm, appSecret: event.target.value })} /></label>}
            {!embeddedForm.reuseExistingCredentials && <label className="text-sm text-zinc-200">Verify Token<input required type="password" autoComplete="new-password" className={`mt-2 ${inputClass}`} value={embeddedForm.verifyToken} onChange={(event) => setEmbeddedForm({ ...embeddedForm, verifyToken: event.target.value })} /></label>}
            <label className="text-sm text-zinc-200 sm:col-span-2">Graph API<input required className={`mt-2 ${inputClass}`} value={embeddedForm.graphVersion} onChange={(event) => setEmbeddedForm({ ...embeddedForm, graphVersion: event.target.value })} /></label>
          </div>
          {saveEmbeddedConfig.error && <p className="mt-4 text-sm text-red-300">{saveEmbeddedConfig.error.message}</p>}
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={saveEmbeddedConfig.isPending} onClick={() => setShowEmbeddedConfig(false)}>Cancelar</Button>
            <Button
              loading={saveEmbeddedConfig.isPending}
              disabled={!embeddedForm.appId.trim() || !embeddedForm.configId.trim() || !embeddedForm.graphVersion.trim() || (!embeddedForm.reuseExistingCredentials && (!embeddedForm.appSecret.trim() || !embeddedForm.verifyToken.trim()))}
              onClick={() => saveEmbeddedConfig.mutate()}
            >Salvar no cofre</Button>
          </div>
        </Modal>
      )}
    </Card>
  )
}
