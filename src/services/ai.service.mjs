import { ValidationError } from '../lib/errors.mjs';
import { parseTags } from './listing.service.mjs';

export function createAiService({ db, config, logger, metrics }) {
  async function draftBundle(body) {
    metrics?.increment('aiRequestsTotal');
    const items = String(body?.items || '').trim().slice(0, 2000);
    const shop = String(body?.shop || '').trim().slice(0, 100);
    const category = String(body?.category || 'Bakery').trim().slice(0, 60);
    if (!items || !shop) {
      throw new ValidationError('Add the surplus items and shop name first.');
    }

    const fallbackPrice = Math.max(0.5, Number(body.originalValue || 12) * 0.5);
    const firstItems = items.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean).slice(0, 3);
    const fallbackDraft = {
      title: `Today’s ${category.toLowerCase()} box`,
      description: `A small surplus bundle from ${shop}, packed with ${firstItems.join(', ') || 'today’s leftovers'}. Prepared today; collection before closing. Please check the listed ingredient details.`,
      suggestedPrice: fallbackPrice,
      tags: ['Made today', 'Limited quantity'],
      note: config.aiConfigured
        ? 'Review the draft and set your price before publishing.'
        : 'Demo draft: connect an OpenAI API key for an AI-generated version.'
    };

    if (!config.aiConfigured) {
      metrics?.increment('aiFallbackTotal');
      return fallbackDraft;
    }

    const schema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        suggestedPrice: { type: 'number' },
        tags: { type: 'array', items: { type: 'string' } }
      },
      required: ['title', 'description', 'suggestedPrice', 'tags']
    };

    const instructions = 'You write concise, honest surplus food listings for a same-day local marketplace. Use only seller-provided facts. Never invent ingredients, allergens, quality, freshness, or availability.';
    const promptInput = JSON.stringify({
      shop,
      category,
      items,
      originalValue: Number(body.originalValue || 0),
      sellerNotes: String(body.notes || '').slice(0, 1000),
      ingredients: String(body.ingredients || '').slice(0, 1000)
    });

    try {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { authorization: `Bearer ${config.openaiApiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: config.openaiModel,
          instructions,
          input: promptInput,
          text: { format: { type: 'json_schema', name: 'lastplate_listing', strict: true, schema } }
        })
      });

      if (response.ok) {
        const data = await response.json();
        const text = data.output_text || data.output?.flatMap((item) => item.content || []).find((item) => item.type === 'output_text')?.text;
        if (text) {
          return { ...JSON.parse(text), note: 'AI draft. Review every detail and approve it before publishing.' };
        }
      }

      const chatResponse = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${config.openaiApiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: config.openaiModel,
          messages: [
            { role: 'system', content: instructions },
            { role: 'user', content: promptInput }
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'lastplate_listing', strict: true, schema } }
        })
      });

      if (chatResponse.ok) {
        const chatData = await chatResponse.json();
        const text = chatData.choices?.[0]?.message?.content;
        if (text) {
          return { ...JSON.parse(text), note: 'AI draft. Review every detail and approve it before publishing.' };
        }
      }

      metrics?.increment('aiFallbackTotal');
      return fallbackDraft;
    } catch (error) {
      metrics?.increment('aiFallbackTotal');
      logger.warn('openai_draft_fallback', { error });
      return fallbackDraft;
    }
  }

  function rankLocalFallback(catalog, cleanedQuery) {
    const terms = cleanedQuery.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
    const priceCapMatch = cleanedQuery.match(/under\s*\$?(\d+(?:\.\d+)?)/i);
    const maxPrice = priceCapMatch ? Number(priceCapMatch[1]) : null;

    const scored = catalog.map((item) => {
      const hay = `${item.title} ${item.description} ${item.category} ${item.shop} ${item.tags.join(' ')}`.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (hay.includes(term)) score += 2;
      }
      if (maxPrice !== null && item.price <= maxPrice) score += 3;
      if (maxPrice !== null && item.price > maxPrice) score -= 5;
      return { item, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 3).map(({ item }) => ({
      listingId: Number(item.id),
      reason: `Good fit for: ${cleanedQuery.slice(0, 80)}`
    }));
  }

  async function recommendBundles(query) {
    metrics?.increment('aiRequestsTotal');
    const cleanedQuery = String(query || '').trim().slice(0, 500);
    if (!cleanedQuery) {
      throw new ValidationError('Tell LastPlate what you are looking for.');
    }

    if (/allerg|anaphyl|celiac|coeliac/i.test(cleanedQuery)) {
      throw new ValidationError(
        'For allergy or medical dietary needs, review the shop’s ingredient details and contact the shop directly. LastPlate’s AI cannot verify food safety.'
      );
    }

    const rows = db.prepare(`
      SELECT l.*, COALESCE(o.name, u.name) AS shop_name
      FROM listings l
      JOIN users u ON u.id = l.seller_id
      LEFT JOIN organizations o ON o.id = l.organization_id
      WHERE l.status = 'active' AND l.quantity > 0
      ORDER BY l.created_at DESC
    `).all();

    if (!rows.length) {
      return {
        message: 'No surplus bundles are currently available on the menu. Check back soon!',
        recommendations: []
      };
    }

    const catalog = rows.map((r) => ({
      id: String(r.id),
      title: r.title,
      description: r.description,
      shop: r.shop_name,
      category: r.category,
      price: Number(r.price),
      pickupBy: r.pickup_by,
      address: r.address,
      tags: parseTags(r.tags),
      quantity: Number(r.quantity)
    }));

    const fallbackRecommendations = rankLocalFallback(catalog, cleanedQuery);

    if (!config.aiConfigured) {
      metrics?.increment('aiFallbackTotal');
      return {
        message: 'Here are a few good matches based on your request and the current menu.',
        recommendations: fallbackRecommendations
      };
    }

    const schema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        message: { type: 'string' },
        recommendations: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: { listingId: { type: 'string' }, reason: { type: 'string' } },
            required: ['listingId', 'reason']
          }
        }
      },
      required: ['message', 'recommendations']
    };

    const instructions = 'You are LastPlate, a concise local surplus-food discovery assistant. Match the shopper request to at most three available bundles in the supplied catalog. Recommend only items that exist in the catalog.';
    const promptInput = JSON.stringify({ shopperRequest: cleanedQuery, availableBundles: catalog });

    try {
      let result = null;

      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { authorization: `Bearer ${config.openaiApiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: config.openaiModel,
          instructions,
          input: promptInput,
          text: { format: { type: 'json_schema', name: 'lastplate_recommendations', strict: true, schema } }
        })
      });

      if (response.ok) {
        const data = await response.json();
        const text = data.output_text || data.output?.flatMap((item) => item.content || []).find((item) => item.type === 'output_text')?.text;
        if (text) result = JSON.parse(text);
      } else {
        const chatResponse = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: `Bearer ${config.openaiApiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: config.openaiModel,
            messages: [
              { role: 'system', content: instructions },
              { role: 'user', content: promptInput }
            ],
            response_format: { type: 'json_schema', json_schema: { name: 'lastplate_recommendations', strict: true, schema } }
          })
        });

        if (chatResponse.ok) {
          const chatData = await chatResponse.json();
          const text = chatData.choices?.[0]?.message?.content;
          if (text) result = JSON.parse(text);
        }
      }

      if (!result) {
        metrics?.increment('aiFallbackTotal');
        return {
          message: 'Here are a few good matches based on your request and the current menu.',
          recommendations: fallbackRecommendations
        };
      }

      const allowed = new Map(catalog.map((item) => [String(item.id), item]));
      const recommendations = (result.recommendations || [])
        .filter((item) => allowed.has(String(item.listingId)))
        .slice(0, 3)
        .map(({ listingId, reason }) => ({
          listingId: Number(listingId),
          reason: String(reason).slice(0, 220)
        }));

      return {
        message: String(result.message || 'Here are a few matches for your request.').slice(0, 300),
        recommendations
      };
    } catch (error) {
      metrics?.increment('aiFallbackTotal');
      logger.warn('openai_recommend_fallback', { error });
      return {
        message: 'Here are a few good matches based on your request and the current menu.',
        recommendations: fallbackRecommendations
      };
    }
  }

  return {
    draftBundle,
    recommendBundles
  };
}
