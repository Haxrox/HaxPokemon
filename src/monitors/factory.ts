import { TRACKED_STORES } from '../config/stores.js';
import { StoreConfig } from '../types/index.js';
import { BaseStoreMonitor } from './base.js';
import { BestBuyMonitor } from './bestbuyMonitor.js';
import { GameStopMonitor } from './gamestopMonitor.js';
import { PokemonCenterMonitor } from './pokemonCenterMonitor.js';
import { ShopifyMonitor } from './shopifyMonitor.js';
import { WalmartMonitor } from './walmartMonitor.js';
import { WooCommerceMonitor } from './woocommerceMonitor.js';

/**
 * Instantiates store monitors for all enabled stores that have a monitor implementation.
 */
export function createMonitors(stores: StoreConfig[] = TRACKED_STORES): BaseStoreMonitor[] {
  const monitors: BaseStoreMonitor[] = [];

  for (const store of stores) {
    if (!store.enabled) continue;

    if (store.id === 'zephyr-epic') {
      monitors.push(new WooCommerceMonitor(store));
    } else if (store.id === 'bestbuy-ca') {
      monitors.push(new BestBuyMonitor(store));
    } else if (store.id === 'gamestop-ca') {
      monitors.push(new GameStopMonitor(store));
    } else if (store.id === 'pokemoncenter-ca') {
      monitors.push(new PokemonCenterMonitor(store));
    } else if (store.id === 'walmart-ca') {
      monitors.push(new WalmartMonitor(store));
    } else if (
      store.id === 'house-of-cards' ||
      store.id === '401-games' ||
      store.id === 'hobbiesville' ||
      store.id === 'facetoface-games'
    ) {
      monitors.push(new ShopifyMonitor(store));
    }
  }

  return monitors;
}
