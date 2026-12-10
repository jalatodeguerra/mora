USERS = {
    1: {"name": "Ada Lovelace", "role": "admin"},
    2: {"name": "Alan Turing", "role": "user"},
}


def fetch_user_data(user_id):
    """Return the profile dict of a user (see fetch_user_data in the docs)."""
    return USERS[user_id]
