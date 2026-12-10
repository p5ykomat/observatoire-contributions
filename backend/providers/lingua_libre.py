"""Identify public Lingua Libre file creations on Wikimedia Commons."""

from pydantic import BaseModel, Field, PositiveInt

from backend.providers.transport import SourceError, Transport

RECORD_TEMPLATE = "Template:Lingua Libre record"


class LinguaLibreRequest(BaseModel):
    revisions: list[PositiveInt] = Field(min_length=1, max_length=50)


async def identify_recordings(transport: Transport, request: LinguaLibreRequest) -> dict:
    revisions = set(request.revisions)
    data = await transport.get(
        "https://commons.wikimedia.org/w/api.php",
        {
            "action": "query",
            "format": "json",
            "formatversion": 2,
            "revids": "|".join(map(str, sorted(revisions))),
            "prop": "imageinfo|templates|revisions",
            "iiprop": "mediatype",
            "tltemplates": RECORD_TEMPLATE,
            "tllimit": "max",
            "rvprop": "ids|user",
        },
        "mediawiki",
    )
    query = data.get("query")
    if not isinstance(query, dict) or data.get("continue"):
        raise SourceError("mediawiki", 502)
    pages = query.get("pages", [])
    if not isinstance(pages, list) or not ("pages" in query or "badrevids" in query):
        raise SourceError("mediawiki", 502)

    verified = set()
    recordings = []
    for page in pages:
        marked = any(t.get("title") == RECORD_TEMPLATE for t in page.get("templates", []))
        media = page.get("imageinfo", [])
        for revision in page.get("revisions", []):
            revision_id = revision.get("revid")
            if revision_id not in revisions:
                continue
            if page.get("ns") == 6 and marked and not media:
                continue
            verified.add(revision_id)
            if (
                page.get("ns") == 6
                and marked
                and media[0].get("mediatype") == "AUDIO"
                and revision.get("parentid") == 0
                and revision.get("user")
                and "userhidden" not in revision
            ):
                recordings.append(
                    {
                        "revision": revision_id,
                        "page_id": page["pageid"],
                        "title": page["title"],
                    }
                )
    return {"recordings": recordings, "unverified": len(revisions - verified)}
