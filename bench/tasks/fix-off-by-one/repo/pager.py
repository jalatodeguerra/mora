def paginate(items, page, size):
    """Items on `page` (1-based) when the list is split into pages of `size`."""
    if page < 1 or size < 1:
        raise ValueError("page and size must be at least 1")
    start = page * size
    end = start + size + 1
    return items[start:end]


def page_count(total, size):
    """Number of pages needed for `total` items."""
    return (total + size - 1) // size
