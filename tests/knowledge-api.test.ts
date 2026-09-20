import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/api/router'

describe('API da base de conhecimento', () => {
  it('usa documentos prontos do índice anterior no rollback e bloqueia mutações', async () => {
    const legacyId = crypto.randomUUID()
    await env.DB.prepare(`INSERT INTO knowledge_documents
      (id,name,mime_type,r2_key,checksum,status,ai_search_instance_id,ai_search_embedding_model)
      VALUES (?1,'rollback.txt','text/plain',?2,?3,'ready','smartzap-knowledge-v2','@cf/baai/bge-m3')`)
      .bind(legacyId, `knowledge/${legacyId}/rollback.txt`, '9'.repeat(64)).run()
    let retrieval: unknown
    const searchInstance = {
      items: { upload: async () => ({ id: 'x' }), delete: async () => {} },
      search: async (input: unknown) => { retrieval = input; return { chunks: [] } },
    }
    const configured = {
      ...env,
      AI_SEARCH_INSTANCE_ID: 'smartzap-knowledge',
      AI_SEARCH_EMBEDDING_MODEL: '@cf/qwen/qwen3-embedding-0.6b',
      AI_SEARCH_ROLLBACK_MODE: 'true',
      AI_SEARCH: { create: async () => searchInstance, get: () => searchInstance },
    } as unknown as Env

    const searchResponse = await createApp().fetch(new Request('https://x.com/api/knowledge/search', {
      method: 'POST', headers: { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'conteúdo de rollback' }),
    }), configured)
    expect(searchResponse.status).toBe(200)
    const documentIds = (
      retrieval as { ai_search_options: { retrieval: { filters: { document_id: { $in: string[] } } } } }
    ).ai_search_options.retrieval.filters.document_id.$in
    expect(documentIds).toContain(legacyId)

    const mutationResponse = await createApp().fetch(new Request('https://x.com/api/knowledge/documents', {
      method: 'POST', headers: { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'nao-criar.txt', mimeType: 'text/plain', content: 'bloqueado' }),
    }), configured)
    expect(mutationResponse.status).toBe(409)
    await expect(mutationResponse.json()).resolves.toMatchObject({ code: 'ai_search_rollback_read_only' })
  })

  it('não apresenta nem consulta um ready herdado de outro índice', async () => {
    const staleId = crypto.randomUUID()
    await env.DB.prepare(`INSERT INTO knowledge_documents
      (id,name,mime_type,r2_key,checksum,status,ai_search_instance_id,ai_search_embedding_model)
      VALUES (?1,'legado.txt','text/plain',?2,?3,'ready','smartzap-knowledge','@cf/baai/bge-base-en-v1.5')`)
      .bind(staleId, `knowledge/${staleId}/legado.txt`, 'e'.repeat(64)).run()
    let retrieval: unknown
    const searchInstance = {
      items: { upload: async () => ({ id: 'x' }), delete: async () => {} },
      search: async (input: unknown) => { retrieval = input; return { chunks: [] } },
    }
    const configured = {
      ...env,
      AI_SEARCH: { create: async () => searchInstance, get: () => searchInstance },
    } as unknown as Env

    const listResponse = await createApp().fetch(new Request(
      'https://x.com/api/knowledge/documents',
      { headers: { 'x-api-key': 'dev-api-key' } },
    ), configured)
    const listed = await listResponse.json() as { items: Array<{ id: string; status: string; error_code: string | null }> }
    expect(listed.items.find((item) => item.id === staleId)).toMatchObject({
      status: 'failed', error_code: 'embedding_reindex_required',
    })

    await createApp().fetch(new Request('https://x.com/api/knowledge/search', {
      method: 'POST', headers: { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'conteúdo legado' }),
    }), configured)
    const documentIds = (
      retrieval as { ai_search_options: { retrieval: { filters: { document_id: { $in: string[] } } } } }
    ).ai_search_options.retrieval.filters.document_id.$in
    expect(documentIds).not.toContain(staleId)
  })

  it('restringe a busca a documentos ativos e prontos', async () => {
    const readyId = crypto.randomUUID()
    const deletedId = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO knowledge_documents (id,name,mime_type,r2_key,checksum,status)
        VALUES (?1,'ativo.txt','text/plain',?2,?3,'ready')`).bind(readyId, `knowledge/${readyId}/ativo.txt`, 'c'.repeat(64)),
      env.DB.prepare(`INSERT INTO knowledge_documents (id,name,mime_type,r2_key,checksum,status)
        VALUES (?1,'removido.txt','text/plain',?2,?3,'deleted')`).bind(deletedId, `knowledge/${deletedId}/removido.txt`, 'd'.repeat(64)),
    ])
    await env.DB.prepare(
      `UPDATE knowledge_documents SET ai_search_instance_id='smartzap-knowledge-v2',
       ai_search_embedding_model='@cf/baai/bge-m3' WHERE id=?1`,
    ).bind(readyId).run()
    let retrieval: unknown
    const searchInstance = { items: { upload: async () => ({ id: 'x' }), delete: async () => {} }, search: async (input: unknown) => { retrieval = input; return { chunks: [] } } }
    const configured = { ...env, AI_SEARCH: { create: async () => searchInstance, get: () => searchInstance } } as unknown as Env
    const response = await createApp().fetch(new Request('https://x.com/api/knowledge/search', {
      method: 'POST', headers: { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' }, body: JSON.stringify({ query: 'conteúdo ativo' }),
    }), configured)
    expect(response.status).toBe(200)
    const documentIds = (
      retrieval as { ai_search_options: { retrieval: { filters: { document_id: { $in: string[] } } } } }
    ).ai_search_options.retrieval.filters.document_id.$in
    expect(documentIds).toContain(readyId)
    expect(documentIds).not.toContain(deletedId)
  })

  it('reindexa pelo arquivo privado e substitui o item antigo', async () => {
    const id = crypto.randomUUID()
    const key = `knowledge/${id}/guia.txt`
    await env.MEDIA.put(key, 'Horário oficial: 9h às 18h.', {
      httpMetadata: { contentType: 'text/plain' },
    })
    await env.DB.prepare(
      `INSERT INTO knowledge_documents
       (id,name,mime_type,r2_key,checksum,status,error_code,ai_search_item_id,
        ai_search_instance_id,ai_search_embedding_model)
       VALUES (?1,'guia.txt','text/plain',?2,?3,'failed','ai_search_unavailable','item-antigo',
       'smartzap-knowledge-v2','@cf/baai/bge-m3')`,
    ).bind(id, key, 'a'.repeat(64)).run()
    const removed: string[] = []
    const uploaded: Array<{ name: string; content: string }> = []
    const searchInstance = {
      items: {
        upload: async (name: string, content: string) => {
          uploaded.push({ name, content })
          return { id: 'item-novo', status: 'ready' }
        },
        delete: async (itemId: string) => { removed.push(itemId) },
      },
      search: async () => ({}),
    }
    const configured = {
      ...env,
      AI_SEARCH: {
        create: async () => searchInstance,
        get: () => searchInstance,
      },
    } as unknown as Env
    const response = await createApp().fetch(new Request(
      `https://x.com/api/knowledge/documents/${id}/reindex`,
      { method: 'POST', headers: { 'x-api-key': 'dev-api-key' } },
    ), configured)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ id, status: 'indexing' })
    expect(removed).toEqual(['item-antigo'])
    expect(uploaded).toEqual([{
      name: `${id}-guia.txt`,
      content: 'Horário oficial: 9h às 18h.',
    }])
    expect(
      await env.DB.prepare(
        `SELECT status,error_code,ai_search_item_id,ai_search_instance_id,
                ai_search_embedding_model FROM knowledge_documents WHERE id=?1`,
      ).bind(id).first(),
    ).toEqual({
      status: 'indexing', error_code: null, ai_search_item_id: 'item-novo',
      ai_search_instance_id: 'smartzap-knowledge-v2',
      ai_search_embedding_model: '@cf/baai/bge-m3',
    })
  })

  it('reindexa item legado sem tentar removê-lo do índice novo', async () => {
    const id = crypto.randomUUID()
    const key = `knowledge/${id}/legado.txt`
    await env.MEDIA.put(key, 'Conteúdo legado preservado para rollback.')
    await env.DB.prepare(`INSERT INTO knowledge_documents
      (id,name,mime_type,r2_key,checksum,status,ai_search_item_id,
       ai_search_instance_id,ai_search_embedding_model)
      VALUES (?1,'legado.txt','text/plain',?2,?3,'failed','item-no-indice-antigo',
      'smartzap-knowledge','@cf/baai/bge-base-en-v1.5')`)
      .bind(id, key, 'f'.repeat(64)).run()
    const removed: string[] = []
    const searchInstance = {
      items: {
        upload: async () => ({ id: 'item-v2', status: 'ready' }),
        delete: async (itemId: string) => { removed.push(itemId) },
      },
      search: async () => ({}),
    }
    const configured = {
      ...env,
      AI_SEARCH: { create: async () => searchInstance, get: () => searchInstance },
    } as unknown as Env
    const response = await createApp().fetch(new Request(
      `https://x.com/api/knowledge/documents/${id}/reindex`,
      { method: 'POST', headers: { 'x-api-key': 'dev-api-key' } },
    ), configured)
    expect(response.status).toBe(202)
    expect(removed).toEqual([])
    expect(await env.DB.prepare(
      `SELECT ai_search_item_id,ai_search_instance_id,ai_search_embedding_model
       FROM knowledge_documents WHERE id=?1`,
    ).bind(id).first()).toEqual({
      ai_search_item_id: 'item-v2',
      ai_search_instance_id: 'smartzap-knowledge-v2',
      ai_search_embedding_model: '@cf/baai/bge-m3',
    })
  })

  it('edita um documento existente e substitui seu item no índice ativo', async () => {
    const id = crypto.randomUUID()
    const key = `knowledge/${id}/faq.txt`
    await env.MEDIA.put(key, 'Conteúdo anterior.')
    await env.DB.prepare(`INSERT INTO knowledge_documents
      (id,name,mime_type,r2_key,checksum,status,ai_search_item_id,
       ai_search_instance_id,ai_search_embedding_model)
      VALUES (?1,'faq.txt','text/plain',?2,?3,'ready','item-anterior',
      'smartzap-knowledge-v2','@cf/baai/bge-m3')`)
      .bind(id, key, '1'.repeat(64)).run()
    const removed: string[] = []
    const uploaded: Array<{ name: string; content: string }> = []
    const searchInstance = {
      items: {
        upload: async (name: string, content: string) => {
          uploaded.push({ name, content })
          return { id: 'item-editado', status: 'ready' }
        },
        delete: async (itemId: string) => { removed.push(itemId) },
      },
      search: async () => ({}),
    }
    const configured = {
      ...env,
      AI_SEARCH: { create: async () => searchInstance, get: () => searchInstance },
    } as unknown as Env

    const response = await createApp().fetch(new Request(
      `https://x.com/api/knowledge/documents/${id}`,
      {
        method: 'PUT',
        headers: { 'x-api-key': 'dev-api-key', 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'faq-atualizada.txt',
          mimeType: 'text/plain',
          content: 'Conteúdo atualizado e reindexado.',
        }),
      },
    ), configured)

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ id, status: 'indexing' })
    expect(removed).toEqual(['item-anterior'])
    expect(uploaded).toEqual([{
      name: `${id}-faq-atualizada.txt`,
      content: 'Conteúdo atualizado e reindexado.',
    }])
    expect(await env.DB.prepare(
      `SELECT name,mime_type,status,error_code,ai_search_item_id,
              ai_search_instance_id,ai_search_embedding_model
       FROM knowledge_documents WHERE id=?1`,
    ).bind(id).first()).toEqual({
      name: 'faq-atualizada.txt',
      mime_type: 'text/plain',
      status: 'indexing',
      error_code: null,
      ai_search_item_id: 'item-editado',
      ai_search_instance_id: 'smartzap-knowledge-v2',
      ai_search_embedding_model: '@cf/baai/bge-m3',
    })
  })

  it('registra falha recuperável quando o arquivo-fonte desapareceu', async () => {
    const id = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO knowledge_documents
       (id,name,mime_type,r2_key,checksum,status)
       VALUES (?1,'ausente.txt','text/plain',?2,?3,'failed')`,
    ).bind(id, `knowledge/${id}/ausente.txt`, 'b'.repeat(64)).run()
    const response = await createApp().fetch(new Request(
      `https://x.com/api/knowledge/documents/${id}/reindex`,
      { method: 'POST', headers: { 'x-api-key': 'dev-api-key' } },
    ), env)
    expect(response.status).toBe(409)
    expect(
      await env.DB.prepare(
        'SELECT status,error_code FROM knowledge_documents WHERE id=?1',
      ).bind(id).first(),
    ).toEqual({ status: 'failed', error_code: 'source_missing' })
  })
})
