"""REST API endpoints for items."""

import logging
import time
from typing import Annotated

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Response
from sqlalchemy import exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session  # noqa: TC002

from chitai.db.engine import get_session
from chitai.db.models import Illustration, Item, ItemIllustration, Language, SessionItem
from chitai.server.routers.schemas import (
    ItemAutocompleteEntry,
    ItemAutocompleteResponse,
    ItemCreateEntry,
    ItemIllustrationEntry,
    ItemListEntry,
    ItemListResponse,
    ItemSearchEntry,
    ItemSearchResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/items", tags=["items"])


@router.post("", response_model=ItemCreateEntry)
async def get_or_create_item(
    text: Annotated[str, Form()],
    language: Annotated[Language, Form()],
    response: Response,
    *,
    db: Annotated[Session, Depends(get_session)],
) -> ItemCreateEntry:
    """Get existing item or create a new one (idempotent).

    Returns 200 with existing item if found, 201 with new item if created.

    Parameters
    ----------
    text : str
        The word, phrase, or sentence (via form data)
    language : Language
        Language of the text: ru, de, or en (via form data)
    db : Session
        Database session (injected)

    Raises
    ------
    HTTPException
        400 if text is empty or only whitespace

    """
    normalized_text = text.strip()
    if not normalized_text:
        raise HTTPException(status_code=400, detail="Text cannot be empty")

    # Try to find existing item
    item = db.scalars(
        select(Item).where(Item.text == normalized_text, Item.language == language)
    ).first()

    if item:
        response.status_code = 200
    else:
        # Create new item
        item = Item(text=normalized_text, language=language)
        db.add(item)
        db.commit()
        db.refresh(item)
        response.status_code = 201

    return ItemCreateEntry(
        id=item.id,
        text=item.text,
        language=item.language,
        created_at=item.created_at,
    )


@router.get("", response_model=ItemListResponse)
async def list_items(db: Annotated[Session, Depends(get_session)]) -> ItemListResponse:
    """List all items with usage statistics and illustration counts.

    Returns all items in the database, enriched with usage count, last used
    timestamp, and illustration count.

    Parameters
    ----------
    db : Session
        Database session (injected)

    Returns
    -------
    ItemListResponse
        List of items with usage statistics

    """
    items_query = (
        select(
            Item,
            func.count(SessionItem.id.distinct()).label("usage_count"),
            func.max(SessionItem.displayed_at).label("last_used_at"),
            func.count(ItemIllustration.id.distinct()).label("illustration_count"),
        )
        .outerjoin(SessionItem, Item.id == SessionItem.item_id)
        .outerjoin(ItemIllustration, Item.id == ItemIllustration.item_id)
        .group_by(Item.id)
        .order_by(Item.created_at.desc())
    )

    results = db.execute(items_query).all()

    items = [
        ItemListEntry(
            id=item.id,
            text=item.text,
            language=item.language,
            created_at=item.created_at,
            usage_count=usage_count or 0,
            last_used_at=last_used_at,
            illustration_count=illustration_count or 0,
            starred=item.starred,
        )
        for item, usage_count, last_used_at, illustration_count in results
    ]

    return ItemListResponse(items=items)


@router.get("/autocomplete", response_model=ItemAutocompleteResponse)
async def autocomplete_items(
    text: str,
    language: Language,
    limit: int = 3,
    *,
    db: Annotated[Session, Depends(get_session)],
) -> ItemAutocompleteResponse:
    """Autocomplete item text based on prefix match.

    Returns items matching the given text prefix, ordered alphabetically. Used for quick
    text entry assistance in the controller UI.

    Parameters
    ----------
    text : str
        Text prefix to match
    language : Language
        Language to filter by (ru, de, en)
    limit : int, optional
        Maximum number of suggestions to return (default 3)
    db : Session
        Database session (injected)

    Returns
    -------
    ItemAutocompleteResponse
        List of matching items (id and text only)

    """
    # Simple prefix match query - no joins needed for fast autocomplete.
    # Case-insensitive: casefold both sides (registered SQL function) so Cyrillic
    # folds, which SQLite's built-in LIKE/lower() do not.
    query = (
        select(Item.id, Item.text)
        .where(func.casefold(Item.text).like(f"{text.casefold()}%"))
        .where(Item.language == language)
        .order_by(Item.text)
        .limit(limit)
    )

    results = db.execute(query).all()

    suggestions = [
        ItemAutocompleteEntry(id=str(item_id), text=item_text)
        for item_id, item_text in results
    ]

    return ItemAutocompleteResponse(suggestions=suggestions)


@router.get("/search", response_model=ItemSearchResponse)
async def search_items(  # noqa: PLR0913
    language: Language,
    q: str | None = None,
    new: bool | None = None,  # noqa: FBT001
    illustrated: bool | None = None,  # noqa: FBT001
    starred: bool | None = None,  # noqa: FBT001
    exclude_session_items: str | None = None,
    limit: Annotated[int, Query(le=1000)] = 100,
    *,
    db: Annotated[Session, Depends(get_session)],
) -> ItemSearchResponse:
    """Search library items with filters.

    Search items by substring match and apply filters. Returns items sorted
    alphabetically by text. Used for library browsing in the controller UI.

    Parameters
    ----------
    language : Language
        Language to filter by (ru, de, en)
    q : str | None
        Substring search text (matches anywhere in item text)
    new : bool | None
        If True, filter to items never used in any session
    illustrated : bool | None
        If True, filter to items with at least one illustration
    starred : bool | None
        If True, filter to starred items only
    exclude_session_items : str | None
        If provided, exclude items that appear in this session
    limit : int
        Maximum number of results to return (default 100)
    db : Session
        Database session (injected)

    Returns
    -------
    ItemSearchResponse
        List of matching items with metadata flags and has_more indicator

    """
    start_time = time.perf_counter()

    usage_count = func.count(SessionItem.id.distinct()).label("usage_count")
    illustration_count = func.count(ItemIllustration.id.distinct()).label(
        "illustration_count"
    )

    query = (
        select(Item, usage_count, illustration_count)
        .outerjoin(SessionItem, Item.id == SessionItem.item_id)
        .outerjoin(ItemIllustration, Item.id == ItemIllustration.item_id)
        .where(Item.language == language)
        .group_by(Item.id)
    )

    if q is not None:
        # Case-insensitive substring match. SQLite's LIKE only folds ASCII, so casefold
        # both sides (registered SQL function) to also fold Cyrillic and non-ASCII text.
        query = query.where(func.casefold(Item.text).like(f"%{q.casefold()}%"))

    if new is True:
        query = query.having(usage_count == 0)

    if illustrated is True:
        query = query.having(illustration_count > 0)

    if starred is True:
        query = query.where(Item.starred.is_(True))

    # At this point `query` carries every content/quality filter but not the
    # session exclusion. Branch off it to both fetch results and detect whether
    # excluding the session's items hides any matches.
    has_in_session_exclusions = False
    if exclude_session_items is not None:
        in_session_sq = (
            select(SessionItem.id)
            .where(
                SessionItem.item_id == Item.id,
                SessionItem.session_id == exclude_session_items,
            )
            .correlate(Item)
        )
        # Does any match (post content filters) belong to the excluded session?
        has_in_session_exclusions = db.execute(
            select(exists(query.where(in_session_sq.exists())))
        ).scalar_one()
        query = query.where(~in_session_sq.exists())

    query = query.order_by(Item.text).limit(limit + 1)

    results = db.execute(query).all()

    has_more = len(results) > limit
    if has_more:
        results = results[:limit]

    result_items = [
        ItemSearchEntry(
            id=item.id,
            text=item.text,
            language=item.language,
            is_new=usage_count == 0,
            has_illustrations=illustration_count > 0,
            starred=item.starred,
        )
        for item, usage_count, illustration_count in results
    ]

    elapsed_ms = (time.perf_counter() - start_time) * 1000
    logger.info(
        "[SEARCH] q=%r filters={new=%s, illustrated=%s, exclude_session_items=%s} "
        "time=%.1fms results=%d has_more=%s has_in_session_exclusions=%s",
        q,
        new,
        illustrated,
        exclude_session_items,
        elapsed_ms,
        len(result_items),
        has_more,
        has_in_session_exclusions,
    )

    return ItemSearchResponse(
        items=result_items,
        has_more=has_more,
        has_in_session_exclusions=has_in_session_exclusions,
    )


@router.get("/{item_id}", response_model=ItemListEntry)
async def get_item(
    item_id: str, db: Annotated[Session, Depends(get_session)]
) -> ItemListEntry:
    """Get a single item with usage statistics and illustration count.

    Parameters
    ----------
    item_id : str
        Item UUID
    db : Session
        Database session (injected)

    Returns
    -------
    ItemListEntry
        Item with usage statistics

    Raises
    ------
    HTTPException
        404 if item not found

    """
    item_query = (
        select(
            Item,
            func.count(SessionItem.id.distinct()).label("usage_count"),
            func.max(SessionItem.displayed_at).label("last_used_at"),
            func.count(ItemIllustration.id.distinct()).label("illustration_count"),
        )
        .outerjoin(SessionItem, Item.id == SessionItem.item_id)
        .outerjoin(ItemIllustration, Item.id == ItemIllustration.item_id)
        .where(Item.id == item_id)
        .group_by(Item.id)
    )

    result = db.execute(item_query).first()

    if not result:
        raise HTTPException(status_code=404, detail="Item not found")

    item, usage_count, last_used_at, illustration_count = result

    return ItemListEntry(
        id=item.id,
        text=item.text,
        language=item.language,
        created_at=item.created_at,
        usage_count=usage_count or 0,
        last_used_at=last_used_at,
        illustration_count=illustration_count or 0,
        starred=item.starred,
    )


@router.put("/{item_id}/star", status_code=204)
async def star_item(item_id: str, db: Annotated[Session, Depends(get_session)]) -> None:
    """Star an item.

    Parameters
    ----------
    item_id : str
        Item UUID
    db : Session
        Database session (injected)

    Raises
    ------
    HTTPException
        404 if item not found

    """
    item = db.get(Item, item_id)

    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    item.starred = True
    db.commit()


@router.delete("/{item_id}/star", status_code=204)
async def unstar_item(
    item_id: str, db: Annotated[Session, Depends(get_session)]
) -> None:
    """Unstar an item.

    Parameters
    ----------
    item_id : str
        Item UUID
    db : Session
        Database session (injected)

    Raises
    ------
    HTTPException
        404 if item not found

    """
    item = db.get(Item, item_id)

    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    item.starred = False
    db.commit()


@router.delete("/{item_id}")
async def delete_item(
    item_id: str, db: Annotated[Session, Depends(get_session)]
) -> dict[str, str]:
    """Delete an item and all its associated session items.

    Parameters
    ----------
    item_id : str
        Item UUID
    db : Session
        Database session (injected)

    Returns
    -------
    dict[str, str]
        Success status

    Raises
    ------
    HTTPException
        404 if item not found

    """
    item = db.get(Item, item_id)

    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    db.delete(item)
    db.commit()

    return {"status": "deleted"}


@router.get("/{item_id}/illustrations", response_model=list[ItemIllustrationEntry])
async def list_item_illustrations(
    item_id: str, db: Annotated[Session, Depends(get_session)]
) -> list[ItemIllustrationEntry]:
    """List all illustrations linked to an item."""
    item = db.get(Item, item_id)

    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    query = (
        select(Illustration)
        .join(ItemIllustration, Illustration.id == ItemIllustration.illustration_id)
        .where(ItemIllustration.item_id == item_id)
        .order_by(Illustration.created_at.desc())
    )

    illustrations = db.scalars(query).all()

    return [
        ItemIllustrationEntry(
            id=illustration.id,
            width=illustration.width,
            height=illustration.height,
        )
        for illustration in illustrations
    ]


@router.post("/{item_id}/illustrations/{illustration_id}", status_code=201)
async def link_illustration_to_item(
    item_id: str,
    illustration_id: str,
    db: Annotated[Session, Depends(get_session)],
) -> dict[str, str]:
    """Link an illustration to an item."""
    item = db.get(Item, item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    illustration = db.get(Illustration, illustration_id)
    if not illustration:
        raise HTTPException(status_code=404, detail="Illustration not found")

    link = ItemIllustration(item_id=item_id, illustration_id=illustration_id)
    db.add(link)

    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(status_code=409, detail="Link already exists") from e

    return {"status": "linked"}


@router.delete("/{item_id}/illustrations/{illustration_id}")
async def unlink_illustration_from_item(
    item_id: str,
    illustration_id: str,
    db: Annotated[Session, Depends(get_session)],
) -> dict[str, str]:
    """Unlink an illustration from an item."""
    link = db.scalars(
        select(ItemIllustration)
        .where(ItemIllustration.item_id == item_id)
        .where(ItemIllustration.illustration_id == illustration_id)
    ).first()

    if not link:
        raise HTTPException(status_code=404, detail="Link not found")

    db.delete(link)
    db.commit()

    return {"status": "unlinked"}
