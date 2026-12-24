import type { GenerationInput, ModelEntry, LocalModelLibrary } from '../shared/types';
import type { ObjectStore } from './objects';
import { CloudProviders, modelCatalog, type Provider } from './providers';

export interface ModelPlugin extends Provider {
  models: ModelEntry[];
  progress?(id: string): {message:string; fraction:number} | undefined;
  validate?(input: GenerationInput): void | Promise<void>;
  library?(): Promise<LocalModelLibrary>;
  deleteVoice?(id: string): Promise<void>;
  retryInterrupted?: boolean;
  shutdown?(): Promise<void>;
}

export class ModelBackend implements Provider {
  readonly models: ModelEntry[];
  private readonly routes = new Map<string, ModelPlugin | CloudProviders>();

  constructor(objects: ObjectStore, env: NodeJS.ProcessEnv, readonly plugin?: ModelPlugin) {
    const cloud = new CloudProviders(objects, env);
    this.models = modelCatalog(env);
    for (const model of this.models) this.routes.set(model.id, cloud);
    if (!plugin) return;
    for (const model of plugin.models) {
      if (this.routes.has(model.id)) throw new Error('模型标识重复：' + model.id);
      this.routes.set(model.id, plugin);
      this.models.push(model);
    }
  }

  private route(id: string) {
    const provider = this.routes.get(id);
    if (!provider) throw new Error('提供此模型的插件未加载：' + id);
    return provider;
  }

  validate(input: GenerationInput) {
    if (this.plugin && this.routes.get(input.model) === this.plugin) return this.plugin.validate?.(input);
    if (input.weightId) throw new Error('所选服务不支持本地权重文件');
  }

  canRetryInterrupted(model: string) {
    return !!this.plugin?.retryInterrupted && this.routes.get(model) === this.plugin;
  }

  submit(input: GenerationInput, userId: string, requestId: string) {
    return this.route(input.model).submit(input, userId, requestId);
  }

  poll(input: GenerationInput, providerId: string) {
    return this.route(input.model).poll(input, providerId);
  }

  deleteVoice(model: string, id: string) {
    const route = this.route(model);
    if (!route.deleteVoice) throw new Error('当前模型插件不支持删除音色');
    return route.deleteVoice(id);
  }
}

export async function loadBackend(objects: ObjectStore, env: NodeJS.ProcessEnv) {
  const name = env.MOOC_MODEL_PLUGIN?.trim();
  if (!name) return new ModelBackend(objects, env);
  if (name !== 'local-presenter') throw new Error('未知的模型插件：' + name);
  const { createPlugin } = await import('./plugins/local-presenter');
  return new ModelBackend(objects, env, createPlugin(objects, env));
}
