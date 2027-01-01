"""Stateless turn routing for Cubiqo. Provider calls stay behind their own gates."""
import json
import re

AGENT = re.compile(r"(repo|code|stack|route|routes|built|framework|implementation|self|yourself|what model|test|tests|regression|diagnostic|runtime|provider|supabase|vercel|nextjs|next\.js|react|agentic|what did you check|what can you inspect|job|jobs|career|resume|linkedin|indeed|dice|application|apply|interview|recruiter|startup|business|market|revenue|investor|investors|funding|brainstorm|validate|validation|customer|competitor|growth|ecomm|ecommerce|shopify|printify|printful|pod|fashion|brand|clothing|sales|marketing|gfx|gfxtools|routine|memory|daily|context|research|browser|extension|social|affiliate|campaign|shopping|food|taxi|calendar|email|smart-home|smart home|cq|messenger|wallet|crypto|payment|self-heal|self heal|reporting|coder|studio|camera|biometric|voice|microphone)", re.IGNORECASE)
MAX_BYTES = 65536


def plan(message, agent_first=False):
    if not isinstance(message, str) or not message.strip():
        raise ValueError("A message is required")
    use_tools = agent_first is True or bool(AGENT.search(message.strip()))
    return {"mode": "agent" if use_tools else "conversation", "version": 1}


def application(environ, start_response):
    def respond(status, data):
        payload = json.dumps(data).encode("utf-8")
        start_response(status, [("Content-Type", "application/json"),
                                ("Content-Length", str(len(payload))),
                                ("Cache-Control", "no-store")])
        return [payload]

    method = environ.get("REQUEST_METHOD")
    if method == "GET":
        return respond("200 OK", {"service": "cubiqo-turns", "version": 1})
    if method != "POST":
        return respond("405 Method Not Allowed", {"error": "POST required"})
    if environ.get("CONTENT_TYPE", "").split(";")[0].strip() != "application/json":
        return respond("415 Unsupported Media Type", {"error": "JSON required"})
    try:
        size = int(environ.get("CONTENT_LENGTH") or 0)
        if size > MAX_BYTES:
            return respond("413 Payload Too Large", {"error": "Message too long"})
        if size <= 0:
            raise ValueError()
        body = json.loads(environ["wsgi.input"].read(size))
        if not isinstance(body, dict):
            raise ValueError()
        decision = plan(body.get("message"), body.get("agentFirst"))
    except (ValueError, RecursionError):
        return respond("400 Bad Request", {"error": "Invalid message"})
    return respond("200 OK", decision)
