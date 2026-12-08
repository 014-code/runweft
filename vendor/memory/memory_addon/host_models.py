"""Host-only model configuration. No provider key or network fallback in this distribution."""
import os
from urllib.parse import urlsplit
from .configuration import MemoryError


def host_models():
    base = os.environ.get('RUNWEFT_MEMORY_PROXY_URL', '').rstrip('/')
    token = os.environ.get('RUNWEFT_MEMORY_PROXY_TOKEN', '')
    parsed = urlsplit(base)
    if (parsed.scheme != 'http' or parsed.hostname != '127.0.0.1' or not parsed.port
            or parsed.path != '/v1' or parsed.username or parsed.password or parsed.query or parsed.fragment or not token):
        raise MemoryError('HOST_MODEL_PROXY_REQUIRED', '记忆组件必须由本地 Runweft 进程提供模型协议适配')
    return {
        'chat': {'provider': 'openai', 'config': {'model': 'default-chat', 'api_key': token,
                 'openai_base_url': base, 'temperature': 0, 'max_tokens': 4096,
                 'extra_body': {'thinking': {'type': 'disabled'}}}},
        'embedding': {'provider': 'openai', 'config': {'model': os.environ['RUNWEFT_EMBEDDING_ID'], 'api_key': token,
                      'openai_base_url': base, 'embedding_dims': int(os.environ['RUNWEFT_EMBEDDING_DIMENSIONS'])}},
    }


def embedding_signature(model):
    from .configuration import digest
    return digest({'model': model['model'], 'embedding_dims': model['embedding_dims'],
                   'space': os.environ['RUNWEFT_EMBEDDING_SPACE']})


class HostEmbedding:
    """Use the public embedding API; preserve an attempt's failures so Mem0 fallback cannot replay a charged batch."""
    def __init__(self, config, timeout=45):
        import threading
        from .providers import ModelClient
        self.api = ModelClient(config, timeout)
        self.config, self.cache, self.errors = config, {}, {}
        self.lock = threading.RLock()

    def embed(self, text, memory_action=None):
        return self.embed_batch([text], memory_action)[0]

    def embed_batch(self, texts, memory_action='add'):
        import math
        with self.lock:
            if self.errors:
                raise next(iter(self.errors.values()))
            missing = list(dict.fromkeys(text for text in texts if text not in self.cache))
            # The provider executes one item per request. Keep that boundary
            # here as well: a serialized batch must not share one SDK deadline.
            # A failure stops this operation, including Mem0's fallback calls;
            # completed vectors and the original error remain available.
            for text in missing:
                batch = [text]
                try:
                    response = self.api.post('/embeddings', {'model': self.config['model'], 'input': batch,
                        'dimensions': self.config['embedding_dims'], 'encoding_format': 'float'})
                    data = response.get('data')
                    if not isinstance(data, list) or len(data) != len(batch):
                        raise MemoryError('EMBEDDING_PROTOCOL_ERROR', '宿主向量结果数量不匹配')
                    for index, item in enumerate(data):
                        vector = item.get('embedding')
                        if (item.get('index') != index or not isinstance(vector, list) or len(vector) != self.config['embedding_dims']
                                or not all(type(x) in (float, int) and math.isfinite(x) for x in vector)):
                            raise MemoryError('EMBEDDING_PROTOCOL_ERROR', '宿主向量顺序、维度或数值不合法')
                    for text, item in zip(batch, data):
                        self.cache[text] = item['embedding']
                except Exception as error:
                    for text in batch:
                        self.errors[text] = error
                    raise
            return [self.cache[text] for text in texts]

    def close(self):
        self.api.close()

    def raise_if_failed(self):
        # Mem0 may catch both batch and per-item embedding exceptions. Preserve
        # the original failure, including uncertainty, instead of STORAGE_ERROR.
        if self.errors:
            raise next(iter(self.errors.values()))
