from store import fetch_user_data


def describe(user_id):
    profile = fetch_user_data(user_id)
    return "{} ({})".format(profile["name"], profile["role"])
