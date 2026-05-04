import os
import streamlit as st
import streamlit.components.v1 as components


st.set_page_config(page_title="slot.AI Showcase", layout="wide")
st.title("slot.AI Showcase")

default_url = "https://a07c3ba18a9ab9.lhr.life"
app_url = os.getenv("APP_URL", default_url)

st.caption("Embedded Angular demo app")
st.code(app_url)

components.iframe(app_url, height=920, scrolling=True)
