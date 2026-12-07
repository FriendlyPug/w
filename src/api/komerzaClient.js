const config = require('../../config');

class KomerzaClient {
  constructor() {
    this.baseUrl = (config.KOMERZA_API_BASE_URL || 'https://api.komerza.com').replace(/\/$/, '');
    this.apiKey = config.KOMERZA_API_KEY;
    this.defaultStoreId = config.KOMERZA_STORE_ID;
  }

  /**
   * Helper method to perform HTTP requests to Komerza REST API
   */
  async request(endpoint, options = {}, customApiKey = null) {
    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const token = customApiKey || this.apiKey;
    const headers = {
      'User-Agent': 'KomerzaDiscordBot/1.0.0 (elirakeys.xyz Edition)',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    };

    try {
      const response = await fetch(url, {
        ...options,
        headers
      });

      const contentType = response.headers.get('content-type') || '';
      let data = null;
      if (contentType.includes('application/json')) {
        data = await response.json();
      } else {
        data = await response.text();
      }

      if (!response.ok) {
        return {
          success: false,
          statusCode: response.status,
          error: data?.message || data?.error || (typeof data === 'string' ? data : `HTTP ${response.status}: ${response.statusText}`),
          data
        };
      }

      return {
        success: true,
        statusCode: response.status,
        data: data?.data !== undefined ? data.data : data
      };
    } catch (err) {
      return {
        success: false,
        statusCode: 500,
        error: err.message || 'Network request failed'
      };
    }
  }

  resolveStoreId(storeId) {
    const id = storeId || this.defaultStoreId;
    if (!id) {
      throw new Error('KOMERZA_STORE_ID is not configured in .env or passed as parameter.');
    }
    return id;
  }

  /**
   * Retrieve currently authenticated user profile and stores list.
   */
  async getUser(apiKey) {
    return this.request('/user', {}, apiKey);
  }

  /**
   * Retrieve store information.
   */
  async getStore(storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}`, {}, apiKey);
  }

  /**
   * Retrieve list of products in the store (tries /products then /products/all).
   */
  async getProducts(storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    let res = await this.request(`/stores/${resolvedId}/products`, {}, apiKey);

    // If 404 or empty response, attempt /products/all
    const hasData = res.success && res.data && (Array.isArray(res.data) ? res.data.length > 0 : Object.keys(res.data).length > 0);
    if (!hasData) {
      const allRes = await this.request(`/stores/${resolvedId}/products/all`, {}, apiKey);
      if (allRes.success && allRes.data) {
        return allRes;
      }
    }
    return res;
  }

  /**
   * Retrieve product details by ID.
   */
  async getProduct(productId, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/products/${productId}`, {}, apiKey);
  }

  /**
   * Search products by query.
   */
  async searchProducts(query, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/products/search/${encodeURIComponent(query)}`, {}, apiKey);
  }

  /**
   * Retrieve list of orders.
   */
  async getOrders(storeId, params = {}, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    const queryString = new URLSearchParams(params).toString();
    const endpoint = `/stores/${resolvedId}/orders${queryString ? `?${queryString}` : ''}`;
    return this.request(endpoint, {}, apiKey);
  }

  /**
   * Retrieve single order by ID.
   */
  async getOrder(orderId, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/orders/${orderId}`, {}, apiKey);
  }

  /**
   * Search orders by ID or customer email.
   */
  async searchOrders(query, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/orders/search/${encodeURIComponent(query)}`, {}, apiKey);
  }

  /**
   * Force manual delivery of an order.
   */
  async deliverOrder(orderId, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/orders/${orderId}/deliver`, {
      method: 'POST'
    }, apiKey);
  }

  /**
   * Force redelivery of an order.
   */
  async redeliverOrder(orderId, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/orders/${orderId}/redeliver`, {
      method: 'POST'
    }, apiKey);
  }

  /**
   * Refund an order.
   */
  async refundOrder(orderId, storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/orders/${orderId}/refund`, {
      method: 'POST'
    }, apiKey);
  }

  /**
   * Retrieve store coupons.
   */
  async getCoupons(storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/coupons`, {}, apiKey);
  }

  /**
   * Retrieve store customers.
   */
  async getCustomers(storeId, apiKey) {
    const resolvedId = this.resolveStoreId(storeId);
    return this.request(`/stores/${resolvedId}/customers`, {}, apiKey);
  }

  /**
   * Check connection to Komerza API.
   */
  async ping(apiKey) {
    const start = Date.now();
    try {
      const res = await this.getUser(apiKey);
      return {
        online: res.success || res.statusCode === 401 || res.statusCode === 403,
        latencyMs: Date.now() - start,
        authenticated: res.success,
        error: res.error
      };
    } catch (err) {
      return {
        online: false,
        latencyMs: Date.now() - start,
        authenticated: false,
        error: err.message
      };
    }
  }
}

module.exports = new KomerzaClient();
